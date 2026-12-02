//! Merge only: trims a page's `/Resources` to the names its content actually uses, so that
//! resources shared with pages left out of the merge (scans, fonts) are not carried along.

use std::collections::{HashMap, HashSet};
use std::io::Read;

use lopdf::content::Content;
use lopdf::{Dictionary, Document, Object, ObjectId, Stream};

/// Resource categories whose entries are referenced by name from content streams.
const CATEGORIES: [&[u8]; 7] = [b"Font", b"XObject", b"ExtGState", b"ColorSpace", b"Pattern", b"Shading", b"Properties"];
/// Colour space names that are not resources.
const DEVICE_SPACES: [&[u8]; 4] = [b"DeviceGray", b"DeviceRGB", b"DeviceCMYK", b"Pattern"];
/// Colour space resources used implicitly, whenever the matching device space is.
const DEFAULT_SPACES: [&[u8]; 3] = [b"DefaultGray", b"DefaultRGB", b"DefaultCMYK"];
const MAX_DEPTH: usize = 32;

/// Names used per category, e.g. `XObject -> {Im1}`.
type Used = HashMap<&'static [u8], HashSet<Vec<u8>>>;

/// The content of a form or page could not be read; resources are kept as they are.
struct Unreadable;

/// Gives `page_id` an owned `/Resources` dictionary holding only the names its content uses
/// (directly or through Form XObjects), and does the same for each Form XObject it reaches
/// that has its own `/Resources`. `/ProcSet` and unknown keys are kept. If the page's content
/// (or that of a form that borrows the page's resources) can't be decoded, the page is left
/// unchanged; such a form with its own resources is left unchanged on its own.
/// The page (or form) is also left unchanged when something it uses draws with its
/// resources without having its own (see [`borrows_resources`]), or when an annotation's
/// appearance has no `/Resources` (viewers then fall back to the page's).
/// Annotation appearance streams themselves are not touched.
pub(crate) fn trim_page_resources(doc: &mut Document, page_id: ObjectId) {
    let Ok(page) = doc.get_dictionary(page_id) else { return };
    let Some(resources) = page.get(b"Resources").ok().and_then(|r| resolve_dict(doc, r)) else { return };
    let Some(data) = page_content(doc, page_id) else { return };

    let mut walk = Walk { doc, forms: HashMap::new(), stack: Vec::new() };
    let mut used = Used::new();
    if walk.scan(&data, resources, &mut used).is_err() {
        return;
    }
    let keep_whole = borrows_resources(doc, resources, &used) || appearance_borrows(doc, page);
    let trimmed = (!keep_whole).then(|| trim(doc, resources, &used));
    let forms = walk.forms;

    if let (Some(trimmed), Ok(page)) = (trimmed, doc.get_dictionary_mut(page_id)) {
        page.set("Resources", Object::Dictionary(trimmed));
    }
    for (id, resources) in forms {
        if let (Some(resources), Ok(Object::Stream(form))) = (resources, doc.get_object_mut(id)) {
            form.dict.set("Resources", Object::Dictionary(resources));
        }
    }
}

struct Walk<'a> {
    doc: &'a Document,
    /// Forms with their own `/Resources`: the trimmed dictionary, or `None` to leave it.
    forms: HashMap<ObjectId, Option<Dictionary>>,
    /// Forms being scanned, for cycle safety.
    stack: Vec<ObjectId>,
}

impl Walk<'_> {
    /// Records the names `data` uses from `resources` into `used`, following Form XObjects.
    fn scan(&mut self, data: &[u8], resources: &Dictionary, used: &mut Used) -> Result<(), Unreadable> {
        let content = Content::decode(data).map_err(|_| Unreadable)?;
        let mut xobjects: Vec<Vec<u8>> = Vec::new();
        for op in &content.operations {
            let name_at = |i: usize| op.operands.get(i).and_then(|o| o.as_name().ok());
            let last_name = || op.operands.last().and_then(|o| o.as_name().ok());
            let (category, name): (&'static [u8], Option<&[u8]>) = match op.operator.as_str() {
                // Inline image dictionaries may name colour spaces; too rare to parse.
                "BI" | "ID" | "EI" => return Err(Unreadable),
                "Do" => (b"XObject", name_at(0)),
                "Tf" => (b"Font", name_at(0)),
                "gs" => (b"ExtGState", name_at(0)),
                "sh" => (b"Shading", name_at(0)),
                "cs" | "CS" => (b"ColorSpace", name_at(0).filter(|n| !DEVICE_SPACES.contains(n))),
                "scn" | "SCN" => (b"Pattern", last_name()),
                "BDC" | "DP" => (b"Properties", name_at(1)),
                _ => continue,
            };
            let Some(name) = name else { continue };
            used.entry(category).or_default().insert(name.to_vec());
            if category == b"XObject" {
                xobjects.push(name.to_vec());
            }
        }
        // lopdf's parser stops silently at the first token it can't read (a form feed, an
        // out-of-range integer), where viewers carry on. So every name that appears in the
        // raw bytes counts as used, in every category: a superset, always safe.
        for name in lexical_names(data) {
            for category in CATEGORIES {
                used.entry(category).or_default().insert(name.clone());
            }
            xobjects.push(name);
        }
        xobjects.sort();
        xobjects.dedup();
        for name in xobjects {
            self.follow_xobject(resources, &name, used)?;
        }
        Ok(())
    }

    fn follow_xobject(&mut self, resources: &Dictionary, name: &[u8], used: &mut Used) -> Result<(), Unreadable> {
        let doc = self.doc;
        let target = resources
            .get(b"XObject")
            .ok()
            .and_then(|x| resolve_dict(doc, x))
            .and_then(|x| x.get(name).ok());
        let Some(Object::Reference(id)) = target else { return Ok(()) };
        let id = *id;
        let Ok(Object::Stream(form)) = doc.get_object(id) else { return Ok(()) };
        if !matches!(form.dict.get(b"Subtype"), Ok(Object::Name(n)) if n == b"Form") {
            return Ok(());
        }
        let own = form.dict.get(b"Resources").ok().and_then(|r| resolve_dict(doc, r));
        match own {
            // Borrows its parent's resources: its names count as the parent's.
            None => {
                if self.stack.contains(&id) || self.stack.len() >= MAX_DEPTH {
                    return Err(Unreadable);
                }
                let data = stream_data(form).ok_or(Unreadable)?;
                self.stack.push(id);
                let result = self.scan(&data, resources, used);
                self.stack.pop();
                result
            }
            Some(own) => {
                if self.forms.contains_key(&id) || self.stack.contains(&id) {
                    return Ok(());
                }
                if self.stack.len() >= MAX_DEPTH {
                    self.forms.insert(id, None);
                    return Ok(());
                }
                self.forms.insert(id, None); // provisional, also guards against cycles
                let mut form_used = Used::new();
                self.stack.push(id);
                let result = match stream_data(form) {
                    Some(data) => self.scan(&data, own, &mut form_used),
                    None => Err(Unreadable),
                };
                self.stack.pop();
                if result.is_ok() && !borrows_resources(doc, own, &form_used) {
                    self.forms.insert(id, Some(trim(doc, own, &form_used)));
                }
                Ok(())
            }
        }
    }
}

/// True if a used Type 3 font, the `/G` group of a used ExtGState's soft mask, or a used
/// tiling pattern has no `/Resources`: it then draws with `resources`, through names the
/// content never mentions.
fn borrows_resources(doc: &Document, resources: &Dictionary, used: &Used) -> bool {
    let used_entries = |category: &'static [u8]| -> Vec<&Dictionary> {
        let Some(entries) = resources.get(category).ok().and_then(|e| resolve_dict(doc, e)) else {
            return Vec::new();
        };
        let Some(names) = used.get(category) else { return Vec::new() };
        entries
            .iter()
            .filter(|(name, _)| names.contains(*name))
            .filter_map(|(_, entry)| dict_of(doc, entry))
            .collect()
    };
    let no_resources = |d: &Dictionary| d.get(b"Resources").is_err();
    let type3 = used_entries(b"Font")
        .into_iter()
        .any(|f| matches!(f.get(b"Subtype"), Ok(Object::Name(n)) if n == b"Type3") && no_resources(f));
    let soft_mask = used_entries(b"ExtGState").into_iter().any(|gs| {
        gs.get(b"SMask")
            .ok()
            .and_then(|m| dict_of(doc, m))
            .and_then(|m| m.get(b"G").ok())
            .and_then(|g| dict_of(doc, g))
            .is_some_and(no_resources)
    });
    let tiling = used_entries(b"Pattern")
        .into_iter()
        .any(|p| matches!(p.get(b"PatternType"), Ok(Object::Integer(1))) && no_resources(p));
    type3 || soft_mask || tiling
}

/// True if an annotation on the page has a normal appearance stream (direct, or one of its
/// states) without `/Resources`.
fn appearance_borrows(doc: &Document, page: &Dictionary) -> bool {
    let Some(annots) = page.get(b"Annots").ok().and_then(|a| resolve(doc, a).as_array().ok()) else {
        return false;
    };
    let stream_lacks =
        |obj: &Object| matches!(resolve(doc, obj), Object::Stream(s) if s.dict.get(b"Resources").is_err());
    annots.iter().filter_map(|a| dict_of(doc, a)).any(|annot| {
        let normal = annot.get(b"AP").ok().and_then(|ap| dict_of(doc, ap)).and_then(|ap| ap.get(b"N").ok());
        let Some(normal) = normal else { return false };
        match resolve(doc, normal) {
            Object::Stream(_) => stream_lacks(normal),
            Object::Dictionary(states) => states.iter().any(|(_, state)| stream_lacks(state)),
            _ => false,
        }
    })
}

/// Every `/Name` token in `data`, with `#xx` escapes decoded (and also as spelled).
fn lexical_names(data: &[u8]) -> HashSet<Vec<u8>> {
    let is_end = |c: u8| b"\0\t\n\x0C\r ()<>[]{}/%".contains(&c);
    let hex = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    let mut names = HashSet::new();
    let mut i = 0;
    while i < data.len() {
        if data[i] != b'/' {
            i += 1;
            continue;
        }
        i += 1;
        let start = i;
        let mut name = Vec::new();
        while i < data.len() && !is_end(data[i]) {
            if data[i] == b'#' && i + 2 < data.len() {
                if let (Some(hi), Some(lo)) = (hex(data[i + 1]), hex(data[i + 2])) {
                    name.push(hi << 4 | lo);
                    i += 3;
                    continue;
                }
            }
            name.push(data[i]);
            i += 1;
        }
        if !name.is_empty() {
            names.insert(data[start..i].to_vec());
            names.insert(name);
        }
    }
    names
}

/// An owned copy of `resources` keeping, in each name category, only the used names.
fn trim(doc: &Document, resources: &Dictionary, used: &Used) -> Dictionary {
    let mut out = Dictionary::new();
    for (key, value) in resources.iter() {
        let Some(&category) = CATEGORIES.iter().find(|c| **c == key.as_slice()) else {
            out.set(key.clone(), value.clone());
            continue;
        };
        let Some(entries) = resolve_dict(doc, value) else {
            out.set(key.clone(), value.clone());
            continue;
        };
        let names = used.get(category);
        let mut kept = Dictionary::new();
        for (name, entry) in entries.iter() {
            let is_default = category == b"ColorSpace" && DEFAULT_SPACES.contains(&name.as_slice());
            if is_default || names.is_some_and(|n| n.contains(name)) {
                kept.set(name.clone(), entry.clone());
            }
        }
        if !kept.is_empty() {
            out.set(key.clone(), Object::Dictionary(kept));
        }
    }
    out
}

/// The page's content streams, decoded and joined; `None` if any can't be read.
pub(crate) fn page_content(doc: &Document, page_id: ObjectId) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    for id in doc.get_page_contents(page_id) {
        let stream = doc.get_object(id).ok()?.as_stream().ok()?;
        out.extend(stream_data(stream)?);
        out.push(b'\n');
    }
    Some(out)
}

/// The decoded stream data, or `None` if it can't be decoded with certainty.
pub(crate) fn stream_data(stream: &Stream) -> Option<Vec<u8>> {
    if stream.dict.get(b"Filter").is_err() {
        return Some(stream.content.clone());
    }
    let filters = stream.filters().ok()?;
    if !filters.iter().any(|f| f == "FlateDecode") {
        return stream.decompressed_content().ok();
    }
    // lopdf hides inflate errors (it returns what it got so far), so Flate is decoded here,
    // strictly, and only in its plain form.
    let predictor = stream
        .dict
        .get(b"DecodeParms")
        .ok()
        .and_then(|p| p.as_dict().ok())
        .and_then(|p| p.get(b"Predictor").ok())
        .and_then(|p| p.as_i64().ok())
        .unwrap_or(1);
    if filters.len() != 1 || predictor > 1 {
        return None;
    }
    let mut out = Vec::new();
    flate2::read::ZlibDecoder::new(stream.content.as_slice()).read_to_end(&mut out).ok()?;
    Some(out)
}

fn resolve<'a>(doc: &'a Document, obj: &'a Object) -> &'a Object {
    match obj {
        Object::Reference(id) => doc.get_object(*id).unwrap_or(obj),
        other => other,
    }
}

/// The dictionary of a dictionary or stream, following one reference.
fn dict_of<'a>(doc: &'a Document, obj: &'a Object) -> Option<&'a Dictionary> {
    match resolve(doc, obj) {
        Object::Dictionary(d) => Some(d),
        Object::Stream(s) => Some(&s.dict),
        _ => None,
    }
}

fn resolve_dict<'a>(doc: &'a Document, obj: &'a Object) -> Option<&'a Dictionary> {
    match obj {
        Object::Reference(id) => doc.get_object(*id).ok()?.as_dict().ok(),
        Object::Dictionary(d) => Some(d),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn named(names: &[&str]) -> Object {
        let mut d = Dictionary::new();
        for n in names {
            d.set(*n, Object::Integer(1));
        }
        Object::Dictionary(d)
    }

    #[test]
    fn keeps_used_names_of_every_category() {
        let mut doc = Document::with_version("1.7");
        let content = b"/GS1 gs /CS1 cs /DeviceRGB CS /P1 scn 0.5 /P2 SCN /Sh1 sh \
            /OC /MC1 BDC EMC /Tag /MC2 DP BT /F1 12 Tf ET"
            .to_vec();
        let content_id = doc.add_object(Stream::new(Dictionary::new(), content));
        let mut res = Dictionary::new();
        res.set("ExtGState", named(&["GS1", "GS2"]));
        res.set("ColorSpace", named(&["CS1", "CS2", "DefaultRGB"]));
        res.set("Pattern", named(&["P1", "P2", "P3"]));
        res.set("Shading", named(&["Sh1", "Sh2"]));
        res.set("Properties", named(&["MC1", "MC2", "MC3"]));
        res.set("Font", named(&["F1", "F2"]));
        res.set("XObject", named(&["Im9"]));
        res.set("ProcSet", Object::Array(vec![Object::Name(b"PDF".to_vec())]));
        let mut page = Dictionary::new();
        page.set("Type", Object::Name(b"Page".to_vec()));
        page.set("Contents", Object::Reference(content_id));
        page.set("Resources", Object::Dictionary(res));
        let page_id = doc.add_object(page);

        trim_page_resources(&mut doc, page_id);

        let res = doc.get_dictionary(page_id).unwrap().get(b"Resources").unwrap().as_dict().unwrap();
        let keys = |cat: &str| -> Vec<String> {
            let mut k: Vec<String> = res
                .get(cat.as_bytes())
                .unwrap()
                .as_dict()
                .unwrap()
                .iter()
                .map(|(k, _)| String::from_utf8_lossy(k).into_owned())
                .collect();
            k.sort();
            k
        };
        assert_eq!(keys("ExtGState"), ["GS1"]);
        assert_eq!(keys("ColorSpace"), ["CS1", "DefaultRGB"]);
        assert_eq!(keys("Pattern"), ["P1", "P2"]);
        assert_eq!(keys("Shading"), ["Sh1"]);
        assert_eq!(keys("Properties"), ["MC1", "MC2"]);
        assert_eq!(keys("Font"), ["F1"]);
        assert!(res.get(b"XObject").is_err(), "unused category dropped");
        assert!(res.get(b"ProcSet").is_ok());
    }
}
