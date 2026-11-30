use lopdf::{Dictionary, Document, Object, ObjectId};

use crate::error::Result;
use crate::pdfobj::{inherited, resolve};

const INHERITABLE: [&[u8]; 4] = [b"Resources", b"MediaBox", b"CropBox", b"Rotate"];

/// Copies inheritable attributes from ancestor `/Pages` nodes onto the page itself, so the
/// page stays correct when it is edited or re-parented.
pub fn materialize_inheritable(doc: &mut Document, page_id: ObjectId) -> Result<()> {
    for key in INHERITABLE {
        if doc.get_dictionary(page_id)?.has(key) {
            continue;
        }
        if let Some(value) = inherited(doc, page_id, key)?.cloned() {
            doc.get_dictionary_mut(page_id)?.set(key.to_vec(), value);
        }
    }
    Ok(())
}

/// A resource to register on a page: (`/Font` | `/XObject` | `/ExtGState`, name, object).
pub struct ResourceEntry {
    pub category: &'static str,
    pub name: String,
    pub target: ObjectId,
}

/// Adds resources to a page **without mutating shared resource dictionaries**: the page's
/// effective `/Resources` (and each touched sub-dictionary) is cloned into a page-local inline dict.
pub fn merge_page_resources(doc: &mut Document, page_id: ObjectId, entries: &[ResourceEntry]) -> Result<()> {
    if entries.is_empty() {
        return Ok(());
    }
    materialize_inheritable(doc, page_id)?;

    let mut resources = owned_dict(doc, doc.get_dictionary(page_id)?.get(b"Resources").ok())?;
    for entry in entries {
        let mut sub = owned_dict(doc, resources.get(entry.category.as_bytes()).ok())?;
        sub.set(entry.name.as_str(), Object::Reference(entry.target));
        resources.set(entry.category, Object::Dictionary(sub));
    }
    doc.get_dictionary_mut(page_id)?
        .set("Resources", Object::Dictionary(resources));
    Ok(())
}

fn owned_dict(doc: &Document, obj: Option<&Object>) -> Result<Dictionary> {
    Ok(match obj {
        Some(obj) => resolve(doc, obj)?
            .as_dict()
            .map(|d| d.clone())
            .unwrap_or_else(|_| Dictionary::new()),
        None => Dictionary::new(),
    })
}
