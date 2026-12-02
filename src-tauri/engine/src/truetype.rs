//! Glyph pruning for embedded TrueType fonts (`/FontFile2`), including CFF-flavoured
//! OpenType ones, which some producers embed there too.
//!
//! Unused glyphs are emptied but keep their glyph ids, so nothing that refers to glyphs by id
//! (content streams, `/W` widths, `CIDToGIDMap`) has to change. Tables a PDF renderer never
//! reads (OpenType layout, device metrics, signatures, glyph names) are dropped.

use std::collections::BTreeSet;

/// Tables PDF rendering does not use: shaping already happened when the PDF was made.
const DROPPED: [&[u8; 4]; 13] = [
    b"GSUB", b"GPOS", b"GDEF", b"BASE", b"JSTF", b"MATH", b"kern", b"morx", b"mort", b"feat", b"DSIG", b"hdmx", b"LTSH",
];
/// Per-glyph device metrics, invalid once glyphs are emptied.
const ALSO_DROPPED: [&[u8; 4]; 1] = [b"VDMX"];

struct Table<'a> {
    tag: [u8; 4],
    data: &'a [u8],
}

fn u16_at(d: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(d.get(at..at + 2)?.try_into().ok()?))
}

fn u32_at(d: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(d.get(at..at + 4)?.try_into().ok()?))
}

const OTTO: u32 = u32::from_be_bytes(*b"OTTO");

/// The font with every glyph outside `keep` (plus `.notdef` and the components of kept
/// composite glyphs) emptied, or `None` if the font is not one this code understands, or
/// nothing would be removed. A TrueType result is smaller; a CFF one is the same size with
/// the space freed zero-filled (see [`prune_cff`]), so callers compare compressed sizes.
pub(crate) fn prune_glyphs(font: &[u8], keep: &BTreeSet<u16>) -> Option<Vec<u8>> {
    let version = u32_at(font, 0)?;
    if version == OTTO {
        return prune_cff(font, keep);
    }
    if version != 0x0001_0000 && version != u32::from_be_bytes(*b"true") {
        return None; // a collection, or unknown
    }
    let tables = read_tables(font)?;
    let find = |tag: &[u8; 4]| tables.iter().find(|t| &t.tag == tag).map(|t| t.data);
    let head = find(b"head")?;
    let glyf = find(b"glyf")?;
    let loca = find(b"loca")?;
    let num_glyphs = u16_at(find(b"maxp")?, 4)? as usize;
    let long_loca = match u16_at(head, 50)? {
        0 => false,
        1 => true,
        _ => return None,
    };

    let mut offsets = Vec::with_capacity(num_glyphs + 1);
    for g in 0..=num_glyphs {
        let off = if long_loca { u32_at(loca, g * 4)? as usize } else { u16_at(loca, g * 2)? as usize * 2 };
        offsets.push(off);
    }
    let glyph = |g: usize| -> Option<&[u8]> {
        let (start, end) = (offsets[g], offsets[g + 1]);
        if end < start {
            return None;
        }
        glyf.get(start..end)
    };

    // Kept glyphs and, transitively, the components of composite ones.
    let mut kept = vec![false; num_glyphs];
    let mut queue: Vec<usize> = std::iter::once(0).chain(keep.iter().map(|&g| g as usize)).collect();
    while let Some(g) = queue.pop() {
        if g >= num_glyphs || kept[g] {
            continue; // ids past the end draw .notdef anyway
        }
        kept[g] = true;
        queue.extend(components(glyph(g)?)?);
    }

    let mut new_glyf = Vec::new();
    let mut new_loca = Vec::with_capacity((num_glyphs + 1) * 4);
    for (g, &keep) in kept.iter().enumerate() {
        new_loca.extend((new_glyf.len() as u32).to_be_bytes());
        if keep {
            new_glyf.extend_from_slice(glyph(g)?);
            while new_glyf.len() % 4 != 0 {
                new_glyf.push(0);
            }
        }
    }
    new_loca.extend((new_glyf.len() as u32).to_be_bytes());

    let mut new_head = head.to_vec();
    new_head.get_mut(8..12)?.fill(0); // checkSumAdjustment, set below
    new_head.get_mut(50..52)?.copy_from_slice(&1u16.to_be_bytes()); // long loca
    // Format 3: no glyph names (the 32-byte header is the whole table).
    let new_post = find(b"post").filter(|p| p.len() >= 32).map(|p| {
        let mut p = p[..32].to_vec();
        p[..4].copy_from_slice(&0x0003_0000u32.to_be_bytes());
        p
    });

    let mut out_tables: Vec<([u8; 4], Vec<u8>)> = Vec::new();
    for t in &tables {
        if DROPPED.contains(&&t.tag) || ALSO_DROPPED.contains(&&t.tag) {
            continue;
        }
        let data = match &t.tag {
            b"glyf" => new_glyf.clone(),
            b"loca" => new_loca.clone(),
            b"head" => new_head.clone(),
            b"post" => match &new_post {
                Some(p) => p.clone(),
                None => t.data.to_vec(),
            },
            _ => t.data.to_vec(),
        };
        out_tables.push((t.tag, data));
    }
    let out = assemble(version, out_tables)?;
    (out.len() < font.len()).then_some(out)
}

fn read_tables(font: &[u8]) -> Option<Vec<Table<'_>>> {
    let count = u16_at(font, 4)? as usize;
    let mut tables = Vec::with_capacity(count);
    for i in 0..count {
        let rec = 12 + 16 * i;
        let tag: [u8; 4] = font.get(rec..rec + 4)?.try_into().ok()?;
        let offset = u32_at(font, rec + 8)? as usize;
        let length = u32_at(font, rec + 12)? as usize;
        tables.push(Table { tag, data: font.get(offset..offset.checked_add(length)?)? });
    }
    Some(tables)
}

/// Type 2 `endchar`: an empty glyph.
const ENDCHAR: u8 = 14;
/// The last standard string id in StandardEncoding. `seac`-style accents (`endchar` with
/// four arguments) name their parts by StandardEncoding code, so in a name-keyed font every
/// glyph whose name is one of these is kept.
const LAST_STANDARD_ENCODING_SID: u16 = 149;

/// CFF-flavoured OpenType: unused charstrings become a bare `endchar`. The new, smaller
/// CharStrings INDEX is written where the old one was and the rest of its space is zeroed,
/// so no other offset in the font changes; the zeros cost next to nothing once the stream
/// is Flate-compressed. Subroutines are kept whole.
fn prune_cff(font: &[u8], keep: &BTreeSet<u16>) -> Option<Vec<u8>> {
    let tables = read_tables(font)?;
    let cff = tables.iter().find(|t| &t.tag == b"CFF ")?.data;
    if tables.iter().all(|t| &t.tag != b"head") {
        return None;
    }

    let mut at = *cff.get(2)? as usize; // header size
    at = cff_index(cff, at)?.end; // Name INDEX
    let top = cff_index(cff, at)?;
    if top.count != 1 {
        return None; // a font set
    }
    let top_dict = top.item(cff, 0)?;
    let operators = cff_dict(top_dict)?;
    let operand = |op: u16| operators.iter().find(|(o, _)| *o == op).and_then(|(_, v)| v.last().copied());
    let char_strings = cff_index(cff, usize::try_from(operand(17)?).ok()?)?;
    let glyphs = char_strings.count;
    let cid_keyed = operators.iter().any(|(op, _)| *op == 1230);

    let mut kept = vec![false; glyphs];
    for &g in std::iter::once(&0).chain(keep) {
        if let Some(k) = kept.get_mut(g as usize) {
            *k = true;
        }
    }
    if !cid_keyed {
        let sids = charset_sids(cff, operand(15).unwrap_or(0), glyphs)?;
        for (g, sid) in sids.into_iter().enumerate() {
            if (1..=LAST_STANDARD_ENCODING_SID).contains(&sid) {
                kept[g] = true;
            }
        }
    }
    if kept.iter().all(|&k| k) {
        return None;
    }

    let mut data = Vec::new();
    let mut offsets = Vec::with_capacity(glyphs + 1);
    for (g, &keep) in kept.iter().enumerate() {
        offsets.push(data.len() + 1);
        if keep {
            data.extend_from_slice(char_strings.item(cff, g)?);
        } else {
            data.push(ENDCHAR);
        }
    }
    offsets.push(data.len() + 1);
    let off_size: u8 = match data.len() + 1 {
        n if n <= 0xFF => 1,
        n if n <= 0xFFFF => 2,
        n if n <= 0xFF_FFFF => 3,
        _ => 4,
    };
    let mut index = Vec::new();
    index.extend((glyphs as u16).to_be_bytes());
    index.push(off_size);
    for off in offsets {
        index.extend(&(off as u32).to_be_bytes()[4 - off_size as usize..]);
    }
    index.extend(data);
    let region = char_strings.start..char_strings.end;
    if index.len() > region.len() {
        return None;
    }
    let mut new_cff = cff.to_vec();
    new_cff[region.start..region.start + index.len()].copy_from_slice(&index);
    new_cff[region.start + index.len()..region.end].fill(0);

    let mut out_tables = Vec::new();
    for t in &tables {
        if DROPPED.contains(&&t.tag) {
            continue;
        }
        let data = match &t.tag {
            b"CFF " => new_cff.clone(),
            b"head" => {
                let mut head = t.data.to_vec();
                head.get_mut(8..12)?.fill(0); // checkSumAdjustment, set by `assemble`
                head
            }
            _ => t.data.to_vec(),
        };
        out_tables.push((t.tag, data));
    }
    assemble(OTTO, out_tables)
}

/// A CFF INDEX: where it starts and ends, its item count and its offsets.
struct CffIndex {
    start: usize,
    end: usize,
    count: usize,
    /// Absolute position of each item's start, plus the end of the last.
    bounds: Vec<usize>,
}

impl CffIndex {
    fn item<'a>(&self, cff: &'a [u8], i: usize) -> Option<&'a [u8]> {
        let (start, end) = (*self.bounds.get(i)?, *self.bounds.get(i + 1)?);
        cff.get(start..end.max(start))
    }
}

fn cff_index(cff: &[u8], start: usize) -> Option<CffIndex> {
    let count = u16_at(cff, start)? as usize;
    if count == 0 {
        return Some(CffIndex { start, end: start + 2, count, bounds: vec![] });
    }
    let off_size = *cff.get(start + 2)? as usize;
    if !(1..=4).contains(&off_size) {
        return None;
    }
    let data_base = start + 3 + (count + 1) * off_size - 1; // offsets are 1-based
    let mut bounds = Vec::with_capacity(count + 1);
    for i in 0..=count {
        let at = start + 3 + i * off_size;
        let raw = cff.get(at..at + off_size)?.iter().fold(0usize, |v, &b| v << 8 | b as usize);
        let pos = data_base.checked_add(raw)?;
        if bounds.last().is_some_and(|&prev| pos < prev) || pos > cff.len() {
            return None;
        }
        bounds.push(pos);
    }
    Some(CffIndex { start, end: *bounds.last()?, count, bounds })
}

/// A CFF DICT's operators (two-byte ones as `1200 + second byte`) with their integer
/// operands; real operands read as 0 (none of the ones used here are real).
fn cff_dict(dict: &[u8]) -> Option<Vec<(u16, Vec<i64>)>> {
    let mut out = Vec::new();
    let mut operands = Vec::new();
    let mut i = 0;
    while i < dict.len() {
        let b0 = dict[i];
        match b0 {
            0..=21 => {
                let op = if b0 == 12 {
                    i += 1;
                    1200 + *dict.get(i)? as u16
                } else {
                    b0 as u16
                };
                out.push((op, std::mem::take(&mut operands)));
                i += 1;
            }
            28 => {
                operands.push(i16::from_be_bytes(dict.get(i + 1..i + 3)?.try_into().ok()?) as i64);
                i += 3;
            }
            29 => {
                operands.push(i32::from_be_bytes(dict.get(i + 1..i + 5)?.try_into().ok()?) as i64);
                i += 5;
            }
            30 => {
                i += 1;
                loop {
                    let b = *dict.get(i)?;
                    i += 1;
                    if b & 0x0F == 0x0F || b >> 4 == 0x0F {
                        break;
                    }
                }
                operands.push(0);
            }
            32..=246 => {
                operands.push(b0 as i64 - 139);
                i += 1;
            }
            247..=250 => {
                operands.push((b0 as i64 - 247) * 256 + *dict.get(i + 1)? as i64 + 108);
                i += 2;
            }
            251..=254 => {
                operands.push(-(b0 as i64 - 251) * 256 - *dict.get(i + 1)? as i64 - 108);
                i += 2;
            }
            _ => return None,
        }
    }
    Some(out)
}

/// The string id of each glyph's name, from the charset at `offset`.
fn charset_sids(cff: &[u8], offset: i64, glyphs: usize) -> Option<Vec<u16>> {
    match offset {
        0 => return Some((0..glyphs).map(|g| g as u16).collect()), // ISOAdobe: gid = SID
        1 | 2 => return None,                                      // Expert sets: rare, not mapped
        _ => {}
    }
    let mut at = usize::try_from(offset).ok()?;
    let format = *cff.get(at)?;
    at += 1;
    let mut sids = vec![0u16]; // .notdef
    while sids.len() < glyphs {
        match format {
            0 => {
                sids.push(u16_at(cff, at)?);
                at += 2;
            }
            1 | 2 => {
                let first = u16_at(cff, at)?;
                let left = if format == 1 { *cff.get(at + 2)? as u16 } else { u16_at(cff, at + 2)? };
                at += if format == 1 { 3 } else { 4 };
                sids.extend((0..=left).map(|k| first.wrapping_add(k)));
            }
            _ => return None,
        }
    }
    sids.truncate(glyphs);
    Some(sids)
}

/// Glyph ids a composite glyph is built from; empty for simple and empty glyphs.
fn components(glyph: &[u8]) -> Option<Vec<usize>> {
    if glyph.len() < 10 || (u16_at(glyph, 0)? as i16) >= 0 {
        return Some(Vec::new());
    }
    const ARG_WORDS: u16 = 0x0001;
    const SCALE: u16 = 0x0008;
    const MORE: u16 = 0x0020;
    const XY_SCALE: u16 = 0x0040;
    const TWO_BY_TWO: u16 = 0x0080;
    let mut out = Vec::new();
    let mut pos = 10;
    loop {
        let flags = u16_at(glyph, pos)?;
        out.push(u16_at(glyph, pos + 2)? as usize);
        pos += 4 + if flags & ARG_WORDS != 0 { 4 } else { 2 };
        pos += if flags & TWO_BY_TWO != 0 {
            8
        } else if flags & XY_SCALE != 0 {
            4
        } else if flags & SCALE != 0 {
            2
        } else {
            0
        };
        if flags & MORE == 0 {
            return Some(out);
        }
        if pos > glyph.len() {
            return None;
        }
    }
}

fn checksum(data: &[u8]) -> u32 {
    data.chunks(4).fold(0u32, |sum, chunk| {
        let mut word = [0u8; 4];
        word[..chunk.len()].copy_from_slice(chunk);
        sum.wrapping_add(u32::from_be_bytes(word))
    })
}

/// Writes an sfnt with `tables` (sorted by tag, 4-byte aligned, correct checksums).
fn assemble(version: u32, mut tables: Vec<([u8; 4], Vec<u8>)>) -> Option<Vec<u8>> {
    tables.sort_by_key(|(tag, _)| *tag);
    let n = u16::try_from(tables.len()).ok()?;
    let entry_selector = 15 - n.max(1).leading_zeros() as u16;
    let search_range = (1u16 << entry_selector) * 16;
    let mut out = Vec::new();
    out.extend(version.to_be_bytes());
    out.extend(n.to_be_bytes());
    out.extend(search_range.to_be_bytes());
    out.extend(entry_selector.to_be_bytes());
    out.extend((n * 16 - search_range).to_be_bytes());

    let mut offset = 12 + 16 * tables.len();
    let mut head_at = None;
    for (tag, data) in &tables {
        out.extend(tag);
        out.extend(checksum(data).to_be_bytes());
        out.extend(u32::try_from(offset).ok()?.to_be_bytes());
        out.extend(u32::try_from(data.len()).ok()?.to_be_bytes());
        if tag == b"head" {
            head_at = Some(offset);
        }
        offset += data.len().div_ceil(4) * 4;
    }
    for (_, data) in &tables {
        out.extend(data);
        out.resize(out.len().div_ceil(4) * 4, 0);
    }
    let head_at = head_at?;
    let adjustment = 0xB1B0_AFBAu32.wrapping_sub(checksum(&out));
    out.get_mut(head_at + 8..head_at + 12)?.copy_from_slice(&adjustment.to_be_bytes());
    Some(out)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A minimal TrueType font: `simple` simple glyphs (each 12 bytes of fake outline data,
    /// numberOfContours = 1) followed by one composite glyph built from glyphs 1 and 2.
    pub(crate) fn tiny_font(simple: usize) -> Vec<u8> {
        let mut glyphs: Vec<Vec<u8>> = (0..simple)
            .map(|g| {
                let mut v = vec![0, 1]; // 1 contour
                v.extend([g as u8; 10]);
                v
            })
            .collect();
        let mut composite = vec![0xFF, 0xFF, 0, 0, 0, 0, 0, 0, 0, 0];
        composite.extend([0x00, 0x20, 0x00, 0x01, 0, 0]); // MORE_COMPONENTS, glyph 1, byte args
        composite.extend([0x00, 0x00, 0x00, 0x02, 0, 0]); // glyph 2
        glyphs.push(composite);

        let mut glyf = Vec::new();
        let mut loca = Vec::new();
        for g in &glyphs {
            loca.extend(((glyf.len() / 2) as u16).to_be_bytes());
            glyf.extend(g);
            if glyf.len() % 2 == 1 {
                glyf.push(0);
            }
        }
        loca.extend(((glyf.len() / 2) as u16).to_be_bytes());
        let mut head = vec![0u8; 54];
        head[12..16].copy_from_slice(&0x5F0F_3CF5u32.to_be_bytes());
        let mut maxp = vec![0, 1, 0, 0];
        maxp.extend((glyphs.len() as u16).to_be_bytes());
        let mut post = vec![0, 2, 0, 0];
        post.extend([0u8; 28]);
        post.extend([0u8; 100]); // glyph names, dropped by pruning
        assemble(
            0x0001_0000,
            vec![
                (*b"head", head),
                (*b"maxp", maxp),
                (*b"loca", loca),
                (*b"glyf", glyf),
                (*b"post", post),
                (*b"GSUB", vec![7; 64]),
            ],
        )
        .unwrap()
    }

    pub(crate) fn table<'a>(font: &'a [u8], tag: &[u8; 4]) -> Option<&'a [u8]> {
        let n = u16_at(font, 4)? as usize;
        (0..n).find_map(|i| {
            let rec = 12 + 16 * i;
            (&font[rec..rec + 4] == tag).then(|| {
                let (o, l) = (u32_at(font, rec + 8).unwrap() as usize, u32_at(font, rec + 12).unwrap() as usize);
                &font[o..o + l]
            })
        })
    }

    pub(crate) fn glyph_lengths(font: &[u8]) -> Vec<usize> {
        let loca = table(font, b"loca").unwrap();
        let offs: Vec<usize> = loca.chunks(4).map(|c| u32::from_be_bytes(c.try_into().unwrap()) as usize).collect();
        offs.windows(2).map(|w| w[1] - w[0]).collect()
    }

    #[test]
    fn keeps_used_glyphs_notdef_and_composite_parts() {
        let font = tiny_font(40);
        let composite = 40u16;
        let out = prune_glyphs(&font, &BTreeSet::from([5, composite])).unwrap();
        let lens = glyph_lengths(&out);
        assert_eq!(lens.len(), 41, "glyph ids keep their numbering");
        let kept: Vec<usize> = (0..41).filter(|&g| lens[g] > 0).collect();
        assert_eq!(kept, [0, 1, 2, 5, 40]);
        // Kept glyph data is byte-identical.
        let glyf = table(&out, b"glyf").unwrap();
        let start: usize = lens[..5].iter().sum();
        assert_eq!(&glyf[start..start + 12], &[0, 1, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5]);
        assert!(table(&out, b"GSUB").is_none());
        assert_eq!(table(&out, b"post").unwrap().len(), 32);
        assert_eq!(u16_at(table(&out, b"head").unwrap(), 50), Some(1));
    }

    #[test]
    fn whole_font_checksum_is_valid() {
        let out = prune_glyphs(&tiny_font(40), &BTreeSet::from([3])).unwrap();
        assert_eq!(checksum(&out), 0xB1B0_AFBA);
    }

    #[test]
    fn refuses_otf_without_cff_and_garbage() {
        let mut otf = tiny_font(4);
        otf[..4].copy_from_slice(b"OTTO");
        assert!(prune_glyphs(&otf, &BTreeSet::new()).is_none());
        assert!(prune_glyphs(b"nope", &BTreeSet::new()).is_none());
    }

    #[test]
    fn truncated_composite_is_refused() {
        let font = tiny_font(4);
        let mut bad = font.clone();
        // Cut the composite glyph short by moving the final loca entry back.
        let loca = table(&font, b"loca").unwrap().as_ptr() as usize - font.as_ptr() as usize;
        let last = loca + 5 * 2;
        let end = u16_at(&bad, last).unwrap();
        bad[last..last + 2].copy_from_slice(&(end - 4).to_be_bytes());
        assert!(prune_glyphs(&bad, &BTreeSet::from([4])).is_none());
    }

    fn index(items: &[Vec<u8>]) -> Vec<u8> {
        let mut out = (items.len() as u16).to_be_bytes().to_vec();
        if items.is_empty() {
            return out;
        }
        out.push(4);
        let mut off = 1u32;
        out.extend(off.to_be_bytes());
        for item in items {
            off += item.len() as u32;
            out.extend(off.to_be_bytes());
        }
        items.iter().for_each(|i| out.extend(i));
        out
    }

    /// An OTTO font whose CFF has `glyphs` charstrings of 20 bytes each (glyph g filled with
    /// g, ending in `endchar`). Name-keyed with a format 0 charset giving glyph g the SID
    /// `sid(g)`, or CID-keyed (with `/ROS`) if `cid`.
    fn tiny_otf(glyphs: usize, cid: bool, sid: impl Fn(usize) -> u16) -> Vec<u8> {
        let header = [1u8, 0, 4, 4];
        let names = index(&[b"T".to_vec()]);
        let int = |v: usize| {
            let mut b = vec![29];
            b.extend((v as i32).to_be_bytes());
            b
        };
        let top_len = 2 + 1 + 4 * 2 + (5 + 1) * 2 + if cid { 3 + 2 } else { 0 }; // INDEX of one dict
        let ros: Vec<u8> = if cid { vec![139, 139, 139, 12, 30] } else { vec![] };
        let strings = index(&[]);
        let gsubrs = index(&[]);
        let charset_at = header.len() + names.len() + top_len + strings.len() + gsubrs.len();
        let mut charset = vec![0u8];
        for g in 1..glyphs {
            charset.extend(sid(g).to_be_bytes());
        }
        let char_strings_at = charset_at + charset.len();
        let mut top = ros;
        top.extend(int(charset_at));
        top.push(15);
        top.extend(int(char_strings_at));
        top.push(17);
        let top = index(&[top]);
        assert_eq!(top.len(), top_len);
        let items: Vec<Vec<u8>> = (0..glyphs)
            .map(|g| {
                let mut c = vec![139 + (g % 100) as u8; 19];
                c.push(ENDCHAR);
                c
            })
            .collect();
        let mut cff = header.to_vec();
        for part in [names, top, strings, gsubrs, charset, index(&items)] {
            cff.extend(part);
        }
        let mut head = vec![0u8; 54];
        head[12..16].copy_from_slice(&0x5F0F_3CF5u32.to_be_bytes());
        assemble(OTTO, vec![(*b"head", head), (*b"CFF ", cff), (*b"GPOS", vec![9; 40])]).unwrap()
    }

    fn charstrings(font: &[u8]) -> Vec<Vec<u8>> {
        let cff = table(font, b"CFF ").unwrap();
        let mut at = cff[2] as usize;
        at = cff_index(cff, at).unwrap().end;
        let top = cff_index(cff, at).unwrap();
        let ops = cff_dict(top.item(cff, 0).unwrap()).unwrap();
        let cs = ops.iter().find(|(op, _)| *op == 17).unwrap().1[0] as usize;
        let index = cff_index(cff, cs).unwrap();
        (0..index.count).map(|g| index.item(cff, g).unwrap().to_vec()).collect()
    }

    #[test]
    fn cff_empties_unused_charstrings_in_place() {
        // SIDs past StandardEncoding, so only the requested glyphs are kept.
        let font = tiny_otf(30, false, |g| 400 + g as u16);
        let out = prune_glyphs(&font, &BTreeSet::from([4, 7])).unwrap();
        let before = charstrings(&font);
        let after = charstrings(&out);
        assert_eq!(after.len(), 30, "glyph ids keep their numbering");
        for g in 0..30 {
            let expected = if [0, 4, 7].contains(&g) { before[g].clone() } else { vec![ENDCHAR] };
            assert_eq!(after[g], expected, "glyph {g}");
        }
        let cff = table(&out, b"CFF ").unwrap();
        assert_eq!(cff.len(), table(&font, b"CFF ").unwrap().len(), "nothing after CharStrings moves");
        assert!(table(&out, b"GPOS").is_none());
        assert_eq!(checksum(&out), 0xB1B0_AFBA);
        assert!(crate::content::deflate(&out).len() < crate::content::deflate(&font).len());
    }

    #[test]
    fn cff_keeps_standard_encoding_glyphs_for_accents() {
        // Glyphs 1..=5 are named by StandardEncoding SIDs; seac may build accents from them.
        let font = tiny_otf(12, false, |g| if g <= 5 { g as u16 * 20 } else { 300 + g as u16 });
        let after = charstrings(&prune_glyphs(&font, &BTreeSet::from([9])).unwrap());
        let kept: Vec<usize> = (0..12).filter(|&g| after[g] != [ENDCHAR]).collect();
        assert_eq!(kept, [0, 1, 2, 3, 4, 5, 9]);
    }

    #[test]
    fn cff_cid_keyed_keeps_only_used_glyphs() {
        let font = tiny_otf(12, true, |g| g as u16); // charset SIDs mean CIDs here
        let after = charstrings(&prune_glyphs(&font, &BTreeSet::from([2])).unwrap());
        let kept: Vec<usize> = (0..12).filter(|&g| after[g] != [ENDCHAR]).collect();
        assert_eq!(kept, [0, 2]);
    }

    #[test]
    fn cff_with_nothing_to_remove_is_left_alone() {
        let font = tiny_otf(4, true, |g| g as u16);
        assert!(prune_glyphs(&font, &BTreeSet::from([1, 2, 3])).is_none());
    }
}
