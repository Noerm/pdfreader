//! Size reduction for merged documents.

use std::collections::{HashMap, HashSet};

use ::image::imageops::FilterType;
use lopdf::{Dictionary, Document, Object, ObjectId};

use crate::image_codec::{self, Skip};

const IMAGES_KEPT: &str = "Some images could not be compressed and were kept as they are.";

/// Lossless size reduction: drops page thumbnails and `/PieceInfo`, prunes unreferenced
/// objects, then Flate-encodes every stream that isn't already filtered.
pub(crate) fn lossless(doc: &mut Document) {
    let page_ids: Vec<_> = doc.get_pages().values().copied().collect();
    for id in page_ids {
        if let Some(Object::Dictionary(page)) = doc.objects.get_mut(&id) {
            page.remove(b"Thumb");
            page.remove(b"PieceInfo");
        }
    }
    doc.prune_objects();
    // `compress` adds FlateDecode to unfiltered streams; parameters that belonged to no
    // filter would then apply to it and corrupt the data.
    for object in doc.objects.values_mut() {
        if let Object::Stream(stream) = object {
            if stream.dict.get(b"Filter").is_err() {
                stream.dict.remove(b"DecodeParms");
            }
        }
    }
    doc.compress();
}

/// Re-encodes eligible images (see [`image_codec::eligible`]) as baseline JPEG at `quality`,
/// first downscaling any whose longer side exceeds `dpi` across the longer side of the
/// largest page that shows it. An image is replaced only if the result is smaller than its
/// current encoded data; soft masks and ineligible images are left byte-for-byte as they are.
/// Images that fail to decode are kept, with one warning for the whole call.
pub(crate) fn recompress_images(doc: &mut Document, quality: u8, dpi: f64, warnings: &mut Vec<String>) {
    let (largest_page, page_side) = page_sides(doc);
    let masks = mask_ids(doc);
    // `objects` is ordered by id, so the output is reproducible.
    let images: Vec<ObjectId> = doc
        .objects
        .iter()
        .filter(|(id, o)| !masks.contains(id) && o.as_stream().is_ok_and(|s| image_codec::eligible(s).is_some()))
        .map(|(&id, _)| id)
        .collect();

    let mut failed = false;
    for id in images {
        let side = page_side.get(&id).copied().unwrap_or(largest_page);
        if side <= 0.0 {
            continue; // no usable page size to scale against
        }
        let max_side = (dpi * side / 72.0).ceil().max(1.0) as u32;
        let Ok(stream) = doc.get_object(id).and_then(Object::as_stream) else { continue };
        let (jpeg, width, height) = match reencode(stream, quality, max_side) {
            Ok(Some(done)) => done,
            Ok(None) | Err(Skip::Mismatch) => continue,
            Err(Skip::Failed) => {
                failed = true;
                continue;
            }
        };
        let Ok(stream) = doc.get_object_mut(id).and_then(Object::as_stream_mut) else { continue };
        stream.dict.set("Filter", Object::Name(b"DCTDecode".to_vec()));
        stream.dict.remove(b"DecodeParms");
        stream.dict.set("Width", Object::Integer(width as i64));
        stream.dict.set("Height", Object::Integer(height as i64));
        stream.set_content(jpeg);
        stream.allows_compression = false;
    }
    if failed && !warnings.iter().any(|w| w == IMAGES_KEPT) {
        warnings.push(IMAGES_KEPT.to_string());
    }
}

/// The new JPEG data and size, or `None` if it would not be smaller than what's there.
fn reencode(stream: &lopdf::Stream, quality: u8, max_side: u32) -> Result<Option<(Vec<u8>, u32, u32)>, Skip> {
    let Some(info) = image_codec::eligible(stream) else { return Ok(None) };
    let mut img = image_codec::decode(stream, &info)?;
    let (w, h) = (img.width(), img.height());
    let longest = w.max(h);
    if longest > max_side {
        let scale = max_side as f64 / longest as f64;
        let fit = |v: u32| ((v as f64 * scale).round() as u32).clamp(1, max_side);
        img = img.resize_exact(fit(w), fit(h), FilterType::Triangle);
    }
    let mut jpeg = Vec::new();
    // Not `encode_image(&img)`: through `DynamicImage` it would see RGBA and write gray as RGB.
    ::image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, quality)
        .encode(img.as_bytes(), img.width(), img.height(), img.color().into())
        .map_err(|_| Skip::Failed)?;
    Ok((jpeg.len() < stream.content.len()).then(|| (jpeg, img.width(), img.height())))
}

/// The longer MediaBox side of the largest page, and per image drawn directly by a page
/// (through the page's `/Resources /XObject`), that of the largest such page.
fn page_sides(doc: &Document) -> (f64, HashMap<ObjectId, f64>) {
    let mut largest: f64 = 0.0;
    let mut sides: HashMap<ObjectId, f64> = HashMap::new();
    for &page_id in doc.get_pages().values() {
        let Ok(page) = doc.get_dictionary(page_id) else { continue };
        let Some(side) = media_box_side(doc, page) else { continue };
        largest = largest.max(side);
        let xobjects = page
            .get(b"Resources")
            .and_then(|r| resolve(doc, r).as_dict())
            .and_then(|r| r.get(b"XObject"))
            .and_then(|x| resolve(doc, x).as_dict());
        let Ok(xobjects) = xobjects else { continue };
        for (_, item) in xobjects.iter() {
            if let Ok(id) = item.as_reference() {
                let entry = sides.entry(id).or_insert(0.0);
                *entry = entry.max(side);
            }
        }
    }
    (largest, sides)
}

fn media_box_side(doc: &Document, page: &Dictionary) -> Option<f64> {
    let rect = resolve(doc, page.get(b"MediaBox").ok()?).as_array().ok()?;
    let n: Vec<f64> = rect
        .iter()
        .map(|v| match resolve(doc, v) {
            Object::Integer(i) => Some(*i as f64),
            Object::Real(r) => Some(*r as f64),
            _ => None,
        })
        .collect::<Option<_>>()?;
    if n.len() != 4 {
        return None;
    }
    Some((n[2] - n[0]).abs().max((n[3] - n[1]).abs()))
}

/// Streams used as an image's `/SMask` or stencil `/Mask`: never re-encoded.
fn mask_ids(doc: &Document) -> HashSet<ObjectId> {
    doc.objects
        .values()
        .filter_map(|o| o.as_stream().ok())
        .flat_map(|s| [s.dict.get(b"SMask"), s.dict.get(b"Mask")])
        .filter_map(|m| m.ok()?.as_reference().ok())
        .collect()
}

fn resolve<'a>(doc: &'a Document, obj: &'a Object) -> &'a Object {
    match obj {
        Object::Reference(id) => doc.get_object(*id).unwrap_or(obj),
        other => other,
    }
}
