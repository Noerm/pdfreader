//! Small helpers over lopdf objects, kept in one place so the rest of the engine
//! is insulated from lopdf API details.

use lopdf::{Document, Object, ObjectId};

use crate::error::{EngineError, Result};

pub fn name(s: &str) -> Object {
    Object::Name(s.as_bytes().to_vec())
}

pub fn real(v: f64) -> Object {
    Object::Real(v as _)
}

/// Follows a single indirect reference.
pub fn resolve<'a>(doc: &'a Document, obj: &'a Object) -> Result<&'a Object> {
    match obj {
        Object::Reference(id) => Ok(doc.get_object(*id)?),
        other => Ok(other),
    }
}

pub fn number(obj: &Object) -> Option<f64> {
    match obj {
        Object::Integer(i) => Some(*i as f64),
        Object::Real(r) => Some(*r as f64),
        _ => None,
    }
}

pub fn rect(doc: &Document, obj: &Object) -> Option<[f64; 4]> {
    let arr = resolve(doc, obj).ok()?.as_array().ok()?;
    if arr.len() != 4 {
        return None;
    }
    let mut out = [0.0; 4];
    for (slot, item) in out.iter_mut().zip(arr) {
        *slot = number(resolve(doc, item).ok()?)?;
    }
    // Normalize so [x0, y0] is lower-left.
    Some([
        out[0].min(out[2]),
        out[1].min(out[3]),
        out[0].max(out[2]),
        out[1].max(out[3]),
    ])
}

/// Looks up an inheritable page attribute on the page or its `/Parent` chain.
pub fn inherited<'a>(doc: &'a Document, page_id: ObjectId, key: &[u8]) -> Result<Option<&'a Object>> {
    let mut current = page_id;
    for _ in 0..64 {
        let dict = doc.get_dictionary(current)?;
        if let Ok(value) = dict.get(key) {
            return Ok(Some(value));
        }
        match dict.get(b"Parent") {
            Ok(Object::Reference(parent)) => current = *parent,
            _ => return Ok(None),
        }
    }
    Err(EngineError::Structure("page tree too deep or cyclic".into()))
}

pub fn effective_rotation(doc: &Document, page_id: ObjectId) -> Result<i32> {
    let rotation = match inherited(doc, page_id, b"Rotate")? {
        Some(obj) => number(resolve(doc, obj)?).unwrap_or(0.0) as i32,
        None => 0,
    };
    Ok(rotation.rem_euclid(360))
}

/// Decodes a PDF text string (UTF-16BE with BOM, otherwise PDFDocEncoding ≈ Latin-1).
pub fn text_string(obj: &Object) -> Option<String> {
    let Object::String(bytes, _) = obj else { return None };
    if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        Some(String::from_utf16_lossy(&units))
    } else {
        Some(bytes.iter().map(|&b| b as char).collect())
    }
}
