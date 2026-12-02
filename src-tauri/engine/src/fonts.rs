//! Lossless font shrinking: empties the glyphs an embedded TrueType font never shows.
//!
//! Only `Type0` fonts with `/Identity-H` or `/Identity-V` encoding over a `CIDFontType2` are
//! touched. Their text strings are 2-byte CIDs, and `CIDToGIDMap` turns those into glyph ids,
//! so the glyphs in use can be read straight from the content. Glyph ids do not change (see
//! [`truetype::prune_glyphs`]), so no content stream, `/W` array or ToUnicode map is edited.
//!
//! A glyph wrongly treated as unused would vanish from the page, so this is all-or-nothing:
//! if any content stream can't be read with certainty, no font is changed. A font is also
//! left alone if anything refers to it from a place the walk did not read (AcroForm `/DR`,
//! which form filling draws new values with, is the usual one).

use std::collections::{BTreeSet, HashMap, HashSet};

use lopdf::{Dictionary, Document, Object, ObjectId};

use crate::content::deflate;
use crate::truetype;
use crate::used_resources::stream_data;

const MAX_DEPTH: usize = 32;
/// Content bytes read before giving up (borrowed forms and Type 3 glyphs are re-read per use).
const MAX_WORK: usize = 256 << 20;

/// Something could not be read with certainty; no font is changed.
struct Unsure;

/// Empties the unused glyphs of every embedded font where that is provably safe.
pub(crate) fn prune_embedded_fonts(doc: &mut Document) {
    let candidates = candidates(doc);
    if candidates.is_empty() {
        return;
    }
    let mut walk = Walk { doc, glyphs: HashMap::new(), owners: HashSet::new(), seen: HashSet::new(), depth: 0, work: 0 };
    if walk.pages().is_err() {
        return;
    }
    let Walk { glyphs: codes, owners, .. } = walk;
    let sources = reference_sources(doc);
    let sources_of = |id: ObjectId| -> Vec<Source> { sources.get(&id).map(|s| s.iter().copied().collect()).unwrap_or_default() };

    // Per font file: the glyph ids to keep, or `None` once any user of it is unaccounted for.
    let mut files: HashMap<ObjectId, Option<BTreeSet<u16>>> = HashMap::new();
    // Form filling draws new values with these, so any glyph may be needed later.
    for font in form_fonts(doc) {
        if let Some(c) = candidates.get(&font) {
            files.insert(c.file, None);
        }
    }
    let descriptors: HashSet<ObjectId> = candidates.values().map(|c| c.descriptor).collect();
    let cid_fonts: HashSet<ObjectId> = candidates.values().map(|c| c.cid_font).collect();
    for (&font, c) in &candidates {
        let accounted = sources_of(font).iter().all(|s| matches!(s, Source::Object(id) if owners.contains(id)))
            && sources_of(c.cid_font).iter().all(|s| matches!(s, Source::Object(id) if candidates.contains_key(id)))
            && sources_of(c.descriptor).iter().all(|s| matches!(s, Source::Object(id) if cid_fonts.contains(id)))
            && sources_of(c.file).iter().all(|s| matches!(s, Source::Object(id) if descriptors.contains(id)));
        let entry = files.entry(c.file).or_insert_with(|| Some(BTreeSet::new()));
        match (accounted, entry.as_mut()) {
            (true, Some(keep)) => {
                for &cid in codes.get(&font).into_iter().flatten() {
                    keep.insert(c.gid(cid));
                }
            }
            _ => *entry = None,
        }
    }

    for (file, keep) in files {
        let Some(keep) = keep else { continue };
        let Ok(stream) = doc.get_object(file).and_then(Object::as_stream) else { continue };
        let Some(data) = stream_data(stream) else { continue };
        let Some(pruned) = truetype::prune_glyphs(&data, &keep) else { continue };
        let encoded = deflate(&pruned);
        if encoded.len() >= stream.content.len() {
            continue;
        }
        let Ok(stream) = doc.get_object_mut(file).and_then(Object::as_stream_mut) else { continue };
        stream.dict.set("Filter", Object::Name(b"FlateDecode".to_vec()));
        stream.dict.remove(b"DecodeParms");
        stream.dict.set("Length1", Object::Integer(pruned.len() as i64));
        stream.set_content(encoded);
        stream.allows_compression = false;
    }
}

/// A prunable font: the `Type0` font's descendant, descriptor and `/FontFile2` (all indirect).
struct Candidate {
    cid_font: ObjectId,
    descriptor: ObjectId,
    file: ObjectId,
    /// `None` for `/Identity`, else the decoded `CIDToGIDMap` stream.
    cid_to_gid: Option<Vec<u8>>,
}

impl Candidate {
    fn gid(&self, cid: u16) -> u16 {
        match &self.cid_to_gid {
            None => cid,
            Some(map) => {
                let at = cid as usize * 2;
                map.get(at..at + 2).map_or(0, |b| u16::from_be_bytes([b[0], b[1]]))
            }
        }
    }
}

fn candidates(doc: &Document) -> HashMap<ObjectId, Candidate> {
    let name_is = |d: &Dictionary, key: &[u8], value: &[u8]| matches!(d.get(key), Ok(Object::Name(n)) if n == value);
    let reference = |d: &Dictionary, key: &[u8]| d.get(key).ok().and_then(|o| o.as_reference().ok());
    let mut out = HashMap::new();
    for (&id, object) in &doc.objects {
        let Ok(font) = object.as_dict() else { continue };
        if !name_is(font, b"Subtype", b"Type0")
            || !(name_is(font, b"Encoding", b"Identity-H") || name_is(font, b"Encoding", b"Identity-V"))
        {
            continue;
        }
        let descendants = match font.get(b"DescendantFonts") {
            Ok(Object::Array(a)) => a,
            Ok(Object::Reference(r)) => match doc.get_object(*r) {
                Ok(Object::Array(a)) => a,
                _ => continue,
            },
            _ => continue,
        };
        let [Object::Reference(cid_font)] = descendants.as_slice() else { continue };
        let Ok(cid) = doc.get_dictionary(*cid_font) else { continue };
        if !name_is(cid, b"Subtype", b"CIDFontType2") {
            continue;
        }
        let cid_to_gid = match cid.get(b"CIDToGIDMap") {
            Err(_) => None,
            Ok(Object::Name(n)) if n == b"Identity" => None,
            Ok(Object::Reference(r)) => match doc.get_object(*r).and_then(Object::as_stream).ok().and_then(stream_data) {
                Some(map) => Some(map),
                None => continue,
            },
            _ => continue,
        };
        let Some(descriptor) = reference(cid, b"FontDescriptor") else { continue };
        let Some(file) = doc.get_dictionary(descriptor).ok().and_then(|d| reference(d, b"FontFile2")) else { continue };
        if doc.get_object(file).and_then(Object::as_stream).is_err() {
            continue;
        }
        out.insert(id, Candidate { cid_font: *cid_font, descriptor, file, cid_to_gid });
    }
    out
}

/// The fonts in the AcroForm's default resources (`/DR /Font`).
fn form_fonts(doc: &Document) -> Vec<ObjectId> {
    let fonts = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"AcroForm").ok())
        .and_then(|f| dict_of(doc, f))
        .and_then(|f| f.get(b"DR").ok())
        .and_then(|r| dict_of(doc, r))
        .and_then(|r| r.get(b"Font").ok())
        .and_then(|f| dict_of(doc, f));
    fonts.into_iter().flat_map(|f| f.iter().filter_map(|(_, v)| v.as_reference().ok())).collect()
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Source {
    Object(ObjectId),
    Trailer,
}

/// For every referenced object, the top-level objects (or the trailer) that refer to it.
fn reference_sources(doc: &Document) -> HashMap<ObjectId, HashSet<Source>> {
    fn visit(obj: &Object, source: Source, out: &mut HashMap<ObjectId, HashSet<Source>>) {
        match obj {
            Object::Reference(id) => {
                out.entry(*id).or_default().insert(source);
            }
            Object::Array(items) => items.iter().for_each(|o| visit(o, source, out)),
            Object::Dictionary(d) => d.iter().for_each(|(_, o)| visit(o, source, out)),
            Object::Stream(s) => s.dict.iter().for_each(|(_, o)| visit(o, source, out)),
            _ => {}
        }
    }
    let mut out = HashMap::new();
    for (&id, obj) in &doc.objects {
        visit(obj, Source::Object(id), &mut out);
    }
    for (_, obj) in doc.trailer.iter() {
        visit(obj, Source::Trailer, &mut out);
    }
    out
}

/// The resources in scope.
#[derive(Clone, Copy)]
struct Scope<'a> {
    resources: Option<&'a Dictionary>,
}

struct Walk<'a> {
    doc: &'a Document,
    /// CIDs shown, per font object.
    glyphs: HashMap<ObjectId, HashSet<u16>>,
    /// Objects whose `/Font` resources were read; fonts referred to elsewhere stay whole.
    owners: HashSet<ObjectId>,
    /// (stream, font in effect on entry) already read.
    seen: HashSet<(ObjectId, Option<ObjectId>)>,
    depth: usize,
    /// Content bytes read so far.
    work: usize,
}

impl<'a> Walk<'a> {
    fn pages(&mut self) -> Result<(), Unsure> {
        let doc = self.doc;
        for (_, page_id) in doc.get_pages() {
            let scope = self.inherited_scope(page_id);
            let mut data = Vec::new();
            for id in doc.get_page_contents(page_id) {
                let stream = doc.get_object(id).and_then(Object::as_stream).map_err(|_| Unsure)?;
                data.extend(stream_data(stream).ok_or(Unsure)?);
                data.push(b'\n');
            }
            self.scan(&data, scope, None)?;
            let page = doc.get_dictionary(page_id).map_err(|_| Unsure)?;
            if let Some(annots) = page.get(b"Annots").ok().and_then(|a| resolve(doc, a).as_array().ok()) {
                for annot in annots {
                    self.appearance(annot, scope)?;
                }
            }
        }
        Ok(())
    }

    /// The page's own or inherited `/Resources`.
    fn inherited_scope(&mut self, page_id: ObjectId) -> Scope<'a> {
        let doc = self.doc;
        let mut node = Some(page_id);
        for _ in 0..MAX_DEPTH {
            let Some(id) = node else { break };
            let Ok(dict) = doc.get_dictionary(id) else { break };
            if let Ok(resources) = dict.get(b"Resources") {
                return self.scope(id, resources);
            }
            node = dict.get(b"Parent").ok().and_then(|p| p.as_reference().ok());
        }
        Scope { resources: None }
    }

    /// The scope for a `/Resources` value found in object `holder`. The innermost indirect
    /// object holding its `/Font` dictionary is recorded as read.
    fn scope(&mut self, holder: ObjectId, resources: &'a Object) -> Scope<'a> {
        let doc = self.doc;
        let (resources_owner, resources) = match resources {
            Object::Reference(r) => (*r, doc.get_dictionary(*r).ok()),
            other => (holder, other.as_dict().ok()),
        };
        let font_owner = resources.and_then(|r| r.get(b"Font").ok()).map(|f| match f {
            Object::Reference(r) => *r,
            _ => resources_owner,
        });
        if let Some(owner) = font_owner {
            self.owners.insert(owner);
        }
        Scope { resources }
    }

    /// A stream's own resources, or `parent` if it has none.
    fn own_scope(&mut self, id: ObjectId, dict: &'a Dictionary, parent: Scope<'a>) -> Scope<'a> {
        match dict.get(b"Resources") {
            Ok(r) => self.scope(id, r),
            Err(_) => parent,
        }
    }

    fn appearance(&mut self, annot: &'a Object, page: Scope<'a>) -> Result<(), Unsure> {
        let doc = self.doc;
        let Some(ap) = dict_of(doc, annot).and_then(|a| a.get(b"AP").ok()).and_then(|ap| dict_of(doc, ap)) else {
            return Ok(());
        };
        for (_, entry) in ap.iter() {
            match entry {
                Object::Reference(id) => match doc.get_object(*id) {
                    Ok(Object::Stream(_)) => self.form(*id, page, None)?,
                    Ok(Object::Dictionary(states)) => {
                        for (_, state) in states.iter() {
                            self.form_ref(state, page, None)?;
                        }
                    }
                    _ => {}
                },
                Object::Dictionary(states) => {
                    for (_, state) in states.iter() {
                        self.form_ref(state, page, None)?;
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn form_ref(&mut self, obj: &Object, parent: Scope<'a>, font: Option<ObjectId>) -> Result<(), Unsure> {
        match obj {
            Object::Reference(id) => self.form(*id, parent, font),
            Object::Stream(_) => Err(Unsure), // direct streams are not valid PDF
            _ => Ok(()),
        }
    }

    /// Reads a content-bearing stream (form, appearance, tiling pattern, Type 3 glyph).
    fn form(&mut self, id: ObjectId, parent: Scope<'a>, font: Option<ObjectId>) -> Result<(), Unsure> {
        let doc = self.doc;
        let Ok(Object::Stream(stream)) = doc.get_object(id) else { return Ok(()) };
        if matches!(stream.dict.get(b"Subtype"), Ok(Object::Name(n)) if n != b"Form") {
            return Ok(()); // an image
        }
        let borrows = stream.dict.get(b"Resources").is_err();
        // A form drawing with its caller's resources must be read once per caller.
        if !borrows && !self.seen.insert((id, font)) {
            return Ok(());
        }
        if self.depth >= MAX_DEPTH {
            return Err(Unsure);
        }
        let scope = self.own_scope(id, &stream.dict, parent);
        let data = stream_data(stream).ok_or(Unsure)?;
        self.depth += 1;
        let result = self.scan(&data, scope, font);
        self.depth -= 1;
        result
    }

    fn resource(&self, scope: Scope<'a>, category: &[u8], name: &[u8]) -> Option<&'a Object> {
        let entries = dict_of(self.doc, scope.resources?.get(category).ok()?)?;
        entries.get(name).ok()
    }

    /// Font selection, by `Tf` or by an ExtGState's `/Font`. Type 3 glyphs are read here.
    fn select(&mut self, font: &'a Object, scope: Scope<'a>) -> Result<Option<ObjectId>, Unsure> {
        let id = font.as_reference().ok();
        if let Some(dict) = dict_of(self.doc, font) {
            if matches!(dict.get(b"Subtype"), Ok(Object::Name(n)) if n == b"Type3") {
                let own = match (id, dict.get(b"Resources")) {
                    (Some(id), Ok(r)) => self.scope(id, r),
                    (None, Ok(_)) => return Err(Unsure),
                    (_, Err(_)) => scope,
                };
                if let Some(procs) = dict.get(b"CharProcs").ok().and_then(|p| dict_of(self.doc, p)) {
                    for (_, glyph) in procs.iter() {
                        self.form_ref(glyph, own, None)?;
                    }
                }
            }
        }
        Ok(id)
    }

    fn scan(&mut self, data: &[u8], scope: Scope<'a>, mut font: Option<ObjectId>) -> Result<(), Unsure> {
        self.work += data.len();
        if self.work > MAX_WORK {
            return Err(Unsure);
        }
        let mut saved = Vec::new();
        let mut lexer = Lexer { data, at: 0 };
        let mut operands: Vec<Token> = Vec::new();
        while let Some(token) = lexer.next()? {
            let Token::Op(op) = token else {
                operands.push(token);
                continue;
            };
            let name_at = |i: usize| match operands.get(i) {
                Some(Token::Name(n)) => Some(n.as_slice()),
                _ => None,
            };
            match op {
                b"q" => saved.push(font),
                b"Q" => font = saved.pop().unwrap_or(font),
                b"BI" => return Err(Unsure), // inline image data can't be skipped with certainty
                b"Tf" => {
                    font = match name_at(0).and_then(|n| self.resource(scope, b"Font", n)) {
                        Some(f) => self.select(f, scope)?,
                        None => None,
                    };
                }
                b"gs" => {
                    let gs = name_at(0).and_then(|n| self.resource(scope, b"ExtGState", n));
                    if let Some(gs) = gs.and_then(|g| dict_of(self.doc, g)) {
                        if let Ok(Object::Array(f)) = gs.get(b"Font").map(|f| resolve(self.doc, f)) {
                            if let Some(f) = f.first() {
                                font = self.select(f, scope)?;
                            }
                        }
                        let group = gs.get(b"SMask").ok().and_then(|m| dict_of(self.doc, m)).and_then(|m| m.get(b"G").ok());
                        if let Some(group) = group {
                            self.form_ref(group, scope, None)?;
                        }
                    }
                }
                b"Do" => {
                    if let Some(form) = name_at(0).and_then(|n| self.resource(scope, b"XObject", n)) {
                        self.form_ref(form, scope, font)?;
                    }
                }
                b"scn" | b"SCN" => {
                    let pattern = match operands.last() {
                        Some(Token::Name(n)) => self.resource(scope, b"Pattern", n),
                        _ => None,
                    };
                    if let Some(Object::Reference(id)) = pattern {
                        if self.doc.get_object(*id).and_then(Object::as_stream).is_ok() {
                            self.form(*id, scope, None)?;
                        }
                    }
                }
                b"Tj" | b"'" | b"\"" | b"TJ" => {
                    let mut strings = Vec::new();
                    match operands.last() {
                        Some(Token::Str(s)) => strings.push(s),
                        Some(Token::Array(items)) => {
                            strings.extend(items.iter().filter_map(|t| match t {
                                Token::Str(s) => Some(s),
                                _ => None,
                            }))
                        }
                        _ => {}
                    }
                    if let Some(id) = font {
                        let shown = self.glyphs.entry(id).or_default();
                        for s in strings {
                            for pair in s.chunks(2) {
                                match *pair {
                                    [hi, lo] => shown.insert(u16::from_be_bytes([hi, lo])),
                                    // A stray last byte: readers differ on it, so keep both readings.
                                    [b] => shown.insert(b as u16) | shown.insert((b as u16) << 8),
                                    _ => unreachable!(),
                                };
                            }
                        }
                    }
                }
                _ => {}
            }
            operands.clear();
        }
        Ok(())
    }
}

#[derive(Debug)]
enum Token<'a> {
    Op(&'a [u8]),
    Name(Vec<u8>),
    Str(Vec<u8>),
    Array(Vec<Token<'a>>),
    /// Numbers, booleans, null and dictionaries: their values are not needed.
    Other,
}

/// A strict content-stream tokenizer: anything it does not fully understand is an error,
/// where lopdf's parser would silently stop and lose the rest of the stream.
struct Lexer<'a> {
    data: &'a [u8],
    at: usize,
}

fn is_space(c: u8) -> bool {
    matches!(c, b'\0' | b'\t' | b'\n' | b'\x0C' | b'\r' | b' ')
}

fn is_delimiter(c: u8) -> bool {
    matches!(c, b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%')
}

impl<'a> Lexer<'a> {
    fn peek(&self) -> Option<u8> {
        self.data.get(self.at).copied()
    }

    fn skip_space(&mut self) {
        while let Some(c) = self.peek() {
            if is_space(c) {
                self.at += 1;
            } else if c == b'%' {
                while self.peek().is_some_and(|c| c != b'\n' && c != b'\r') {
                    self.at += 1;
                }
            } else {
                break;
            }
        }
    }

    fn next(&mut self) -> Result<Option<Token<'a>>, Unsure> {
        self.skip_space();
        let Some(c) = self.peek() else { return Ok(None) };
        let token = match c {
            b'/' => {
                self.at += 1;
                Token::Name(self.name())
            }
            b'(' => {
                self.at += 1;
                Token::Str(self.literal()?)
            }
            b'<' if self.data.get(self.at + 1) == Some(&b'<') => {
                self.at += 2;
                self.dictionary()?;
                Token::Other
            }
            b'<' => {
                self.at += 1;
                Token::Str(self.hex()?)
            }
            b'[' => {
                self.at += 1;
                let mut items = Vec::new();
                loop {
                    self.skip_space();
                    if self.peek() == Some(b']') {
                        self.at += 1;
                        break;
                    }
                    match self.next()? {
                        Some(Token::Op(_)) | None => return Err(Unsure),
                        Some(t) => items.push(t),
                    }
                }
                Token::Array(items)
            }
            b')' | b'>' | b']' | b'{' | b'}' => return Err(Unsure),
            _ => {
                let start = self.at;
                while self.peek().is_some_and(|c| !is_space(c) && !is_delimiter(c)) {
                    self.at += 1;
                }
                let word = &self.data[start..self.at];
                let numeric = word.iter().all(|c| c.is_ascii_digit() || matches!(c, b'+' | b'-' | b'.'));
                if numeric || matches!(word, b"true" | b"false" | b"null") {
                    Token::Other
                } else {
                    Token::Op(word)
                }
            }
        };
        Ok(Some(token))
    }

    fn name(&mut self) -> Vec<u8> {
        let hex = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
        let mut name = Vec::new();
        while let Some(c) = self.peek().filter(|&c| !is_space(c) && !is_delimiter(c)) {
            if c == b'#' {
                if let (Some(hi), Some(lo)) =
                    (self.data.get(self.at + 1).and_then(|&c| hex(c)), self.data.get(self.at + 2).and_then(|&c| hex(c)))
                {
                    name.push(hi << 4 | lo);
                    self.at += 3;
                    continue;
                }
            }
            name.push(c);
            self.at += 1;
        }
        name
    }

    fn literal(&mut self) -> Result<Vec<u8>, Unsure> {
        let mut out = Vec::new();
        let mut depth = 1;
        loop {
            let c = self.peek().ok_or(Unsure)?;
            self.at += 1;
            match c {
                b'(' => {
                    depth += 1;
                    out.push(c);
                }
                b')' => {
                    depth -= 1;
                    if depth == 0 {
                        return Ok(out);
                    }
                    out.push(c);
                }
                b'\\' => {
                    let e = self.peek().ok_or(Unsure)?;
                    self.at += 1;
                    match e {
                        b'n' => out.push(b'\n'),
                        b'r' => out.push(b'\r'),
                        b't' => out.push(b'\t'),
                        b'b' => out.push(8),
                        b'f' => out.push(12),
                        b'0'..=b'7' => {
                            let mut v = (e - b'0') as u32;
                            for _ in 0..2 {
                                match self.peek() {
                                    Some(d @ b'0'..=b'7') => {
                                        v = v * 8 + (d - b'0') as u32;
                                        self.at += 1;
                                    }
                                    _ => break,
                                }
                            }
                            out.push(v as u8);
                        }
                        b'\r' => {
                            if self.peek() == Some(b'\n') {
                                self.at += 1;
                            }
                        }
                        b'\n' => {}
                        other => out.push(other), // `\(`, `\)`, `\\`, and unknown escapes
                    }
                }
                b'\r' => {
                    // An end-of-line in a string reads as `\n`.
                    if self.peek() == Some(b'\n') {
                        self.at += 1;
                    }
                    out.push(b'\n');
                }
                _ => out.push(c),
            }
        }
    }

    fn hex(&mut self) -> Result<Vec<u8>, Unsure> {
        let mut digits = Vec::new();
        loop {
            let c = self.peek().ok_or(Unsure)?;
            self.at += 1;
            match c {
                b'>' => break,
                c if is_space(c) => {}
                c => digits.push((c as char).to_digit(16).ok_or(Unsure)? as u8),
            }
        }
        if digits.len() % 2 == 1 {
            digits.push(0);
        }
        Ok(digits.chunks(2).map(|p| p[0] << 4 | p[1]).collect())
    }

    /// Skips a dictionary (after `<<`), e.g. marked-content properties.
    fn dictionary(&mut self) -> Result<(), Unsure> {
        loop {
            self.skip_space();
            if self.data.get(self.at..self.at + 2) == Some(b">>") {
                self.at += 2;
                return Ok(());
            }
            match self.next()? {
                Some(Token::Op(_)) | None => return Err(Unsure),
                Some(_) => {}
            }
        }
    }
}

fn resolve<'a>(doc: &'a Document, obj: &'a Object) -> &'a Object {
    match obj {
        Object::Reference(id) => doc.get_object(*id).unwrap_or(obj),
        other => other,
    }
}

fn dict_of<'a>(doc: &'a Document, obj: &'a Object) -> Option<&'a Dictionary> {
    match resolve(doc, obj) {
        Object::Dictionary(d) => Some(d),
        Object::Stream(s) => Some(&s.dict),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::truetype::tests::{glyph_lengths, tiny_font};
    use lopdf::{dictionary, Stream};

    struct Fixture {
        doc: Document,
        page: ObjectId,
        font: ObjectId,
        cid_font: ObjectId,
        file: ObjectId,
    }

    /// One page drawing `content` with `/F1`, an Identity-H font over `tiny_font(40)`.
    fn fixture(content: &[u8]) -> Fixture {
        let mut doc = Document::with_version("1.7");
        let file = doc.add_object(Stream::new(dictionary! {}, tiny_font(40)));
        let descriptor = doc.add_object(dictionary! { "Type" => "FontDescriptor", "FontFile2" => file });
        let cid_font = doc.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "CIDFontType2", "FontDescriptor" => descriptor,
        });
        let font = doc.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type0", "Encoding" => "Identity-H",
            "DescendantFonts" => vec![cid_font.into()],
        });
        let contents = doc.add_object(Stream::new(dictionary! {}, content.to_vec()));
        let pages_id = doc.new_object_id();
        let page = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "Contents" => contents,
            "MediaBox" => vec![0.into(), 0.into(), 100.into(), 100.into()],
            "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
        });
        doc.objects.insert(pages_id, dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }.into());
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog);
        Fixture { doc, page, font, cid_font, file }
    }

    impl Fixture {
        fn add_form(&mut self, content: &[u8], resources: Option<Dictionary>) -> ObjectId {
            let mut dict = dictionary! { "Type" => "XObject", "Subtype" => "Form" };
            if let Some(r) = resources {
                dict.set("Resources", r);
            }
            let form = self.doc.add_object(Stream::new(dict, content.to_vec()));
            let page = self.doc.get_dictionary_mut(self.page).unwrap();
            let resources = page.get_mut(b"Resources").unwrap().as_dict_mut().unwrap();
            resources.set("XObject", dictionary! { "X1" => form });
            form
        }

        /// The glyphs left non-empty, or `None` if the font file was not changed.
        fn prune(mut self) -> Option<Vec<usize>> {
            let before = self.doc.get_object(self.file).unwrap().as_stream().unwrap().content.clone();
            prune_embedded_fonts(&mut self.doc);
            let stream = self.doc.get_object(self.file).unwrap().as_stream().unwrap();
            if stream.content == before {
                return None;
            }
            let font = stream_data(stream).unwrap();
            assert_eq!(stream.dict.get(b"Length1").unwrap().as_i64().unwrap(), font.len() as i64);
            Some(glyph_lengths(&font).iter().enumerate().filter(|(_, &l)| l > 0).map(|(g, _)| g).collect())
        }
    }

    #[test]
    fn keeps_only_the_glyphs_shown() {
        let f = fixture(b"BT /F1 12 Tf <0005> Tj [(\\000\\007) -120 <000C>] TJ (\\000\\() ' ET");
        // 5, 7, 12 and `(` = 40 (the composite, which pulls in 1 and 2); .notdef always.
        assert_eq!(f.prune(), Some(vec![0, 1, 2, 5, 7, 12, 40]));
    }

    #[test]
    fn follows_forms_and_the_font_they_inherit() {
        let mut f = fixture(b"BT /F1 12 Tf ET q /X1 Do Q");
        f.add_form(b"BT <0003> Tj ET", None); // no Tf: draws with the caller's font
        assert_eq!(f.prune(), Some(vec![0, 3]));
    }

    #[test]
    fn restores_the_font_on_q_and_q() {
        let mut f = fixture(b"BT /F1 12 Tf ET q BT /F2 9 Tf ET Q /X1 Do");
        let other = f.doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
        let page = f.doc.get_dictionary_mut(f.page).unwrap();
        let fonts = page.get_mut(b"Resources").unwrap().as_dict_mut().unwrap().get_mut(b"Font").unwrap();
        fonts.as_dict_mut().unwrap().set("F2", other);
        f.add_form(b"BT <0004> Tj ET", None);
        assert_eq!(f.prune(), Some(vec![0, 4]));
    }

    #[test]
    fn follows_annotation_appearances() {
        let mut f = fixture(b"");
        let ap = f.doc.add_object(Stream::new(
            dictionary! { "Resources" => dictionary! { "Font" => dictionary! { "A" => f.font } } },
            b"BT /A 9 Tf <0006> Tj ET".to_vec(),
        ));
        let annot = f.doc.add_object(dictionary! { "Subtype" => "FreeText", "AP" => dictionary! { "N" => ap } });
        f.doc.get_dictionary_mut(f.page).unwrap().set("Annots", vec![annot.into()]);
        assert_eq!(f.prune(), Some(vec![0, 6]));
    }

    #[test]
    fn maps_cids_through_cid_to_gid_map() {
        let mut f = fixture(b"BT /F1 12 Tf <00010002> Tj ET");
        let map = f.doc.add_object(Stream::new(dictionary! {}, vec![0, 0, 0, 9, 0, 11]));
        f.doc.get_dictionary_mut(f.cid_font).unwrap().set("CIDToGIDMap", map);
        assert_eq!(f.prune(), Some(vec![0, 9, 11]));
    }

    #[test]
    fn leaves_form_field_fonts_whole() {
        let mut f = fixture(b"BT /F1 12 Tf <0005> Tj ET");
        let catalog = f.doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
        let form = dictionary! { "Fields" => vec![], "DR" => dictionary! { "Font" => dictionary! { "Helv" => f.font } } };
        f.doc.get_dictionary_mut(catalog).unwrap().set("AcroForm", form);
        assert_eq!(f.prune(), None);
    }

    #[test]
    fn leaves_fonts_used_from_unread_places_whole() {
        // A form no page draws: its text is never read, so its glyphs are unknown.
        let mut f = fixture(b"BT /F1 12 Tf <0005> Tj ET");
        let resources = dictionary! { "Font" => dictionary! { "F1" => f.font } };
        f.doc.add_object(Stream::new(
            dictionary! { "Type" => "XObject", "Subtype" => "Form", "Resources" => resources },
            b"BT /F1 9 Tf <0009> Tj ET".to_vec(),
        ));
        assert_eq!(f.prune(), None);
    }

    #[test]
    fn leaves_every_font_whole_if_any_content_is_unreadable() {
        for content in [
            &b"BT /F1 12 Tf <0005> Tj ET BI /W 1 /H 1 ID x EI"[..], // inline image
            b"BT /F1 12 Tf (\\000\\005 Tj ET",                     // unterminated string
            b"BT /F1 12 Tf <00GZ> Tj ET",                            // bad hex
            b"BT /F1 12 Tf [<0005> Tj ET",                           // unterminated array
            b"BT /F1 12 Tf <0005> Tj ET ) <0007> Tj",                // stray delimiter
        ] {
            assert_eq!(fixture(content).prune(), None, "{}", String::from_utf8_lossy(content));
        }
    }

    #[test]
    fn a_font_set_through_ext_g_state_counts() {
        let mut f = fixture(b"/G1 gs BT <0008> Tj ET");
        let page = f.doc.get_dictionary_mut(f.page).unwrap();
        let resources = page.get_mut(b"Resources").unwrap().as_dict_mut().unwrap();
        resources.set("ExtGState", dictionary! { "G1" => dictionary! { "Font" => vec![f.font.into(), 12.into()] } });
        assert_eq!(f.prune(), Some(vec![0, 8]));
    }

    #[test]
    fn a_font_shared_with_a_non_identity_encoding_stays_whole() {
        let mut f = fixture(b"BT /F1 12 Tf <0005> Tj ET");
        let other = f.doc.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type0", "Encoding" => "UniJIS-UTF16-H",
            "DescendantFonts" => vec![f.cid_font.into()],
        });
        let page = f.doc.get_dictionary_mut(f.page).unwrap();
        let fonts = page.get_mut(b"Resources").unwrap().as_dict_mut().unwrap().get_mut(b"Font").unwrap();
        fonts.as_dict_mut().unwrap().set("F2", other);
        assert_eq!(f.prune(), None);
    }
}
