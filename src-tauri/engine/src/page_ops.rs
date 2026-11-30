use std::collections::BTreeMap;

use lopdf::{Document, Object, ObjectId};

use crate::error::{EngineError, Result};
use crate::pdfobj::effective_rotation;
use crate::primitives::PageOp;
use crate::resources::materialize_inheritable;

/// Applies page ops in order. Returns `true` if the page tree was rebuilt (deletions/reorders),
/// in which case the caller should prune unreachable objects.
pub fn apply(doc: &mut Document, source_pages: &BTreeMap<u32, ObjectId>, ops: &[PageOp]) -> Result<bool> {
    let mut order: Vec<u32> = source_pages.keys().copied().collect();
    let mut structural = false;

    for (index, op) in ops.iter().enumerate() {
        let invalid = |reason: String| EngineError::InvalidPageOp { index, reason };
        match *op {
            PageOp::Rotate { page, degrees } => {
                if degrees % 90 != 0 {
                    return Err(invalid(format!("rotation {degrees} is not a multiple of 90")));
                }
                if !order.contains(&page) {
                    return Err(invalid(format!("page {page} does not exist or was deleted")));
                }
                let id = source_pages[&page];
                let next = (effective_rotation(doc, id)? + degrees).rem_euclid(360);
                doc.get_dictionary_mut(id)?
                    .set("Rotate", Object::Integer(next as i64));
            }
            PageOp::Delete { page } => {
                let pos = order
                    .iter()
                    .position(|&p| p == page)
                    .ok_or_else(|| invalid(format!("page {page} does not exist or was deleted")))?;
                if order.len() == 1 {
                    return Err(invalid("cannot delete the last remaining page".into()));
                }
                order.remove(pos);
                structural = true;
            }
            PageOp::Reorder { from, to } => {
                let n = order.len() as u32;
                if from < 1 || from > n || to < 1 || to > n {
                    return Err(invalid(format!("positions must be within 1..={n}")));
                }
                let page = order.remove((from - 1) as usize);
                order.insert((to - 1) as usize, page);
                structural = true;
            }
        }
    }

    if structural {
        let ordered: Vec<ObjectId> = order.iter().map(|n| source_pages[n]).collect();
        rebuild_page_tree(doc, &ordered)?;
    }
    Ok(structural)
}

/// Replaces the page tree with a single flat `/Pages` node holding `ordered` pages.
/// Inheritable attributes are copied onto each page first so nothing is lost when
/// intermediate nodes become unreachable.
fn rebuild_page_tree(doc: &mut Document, ordered: &[ObjectId]) -> Result<()> {
    let root_pages = doc.catalog()?.get(b"Pages")?.as_reference()?;
    for &id in ordered {
        materialize_inheritable(doc, id)?;
        doc.get_dictionary_mut(id)?
            .set("Parent", Object::Reference(root_pages));
    }
    let kids = ordered.iter().map(|&id| Object::Reference(id)).collect();
    let root = doc.get_dictionary_mut(root_pages)?;
    root.set("Kids", Object::Array(kids));
    root.set("Count", Object::Integer(ordered.len() as i64));
    Ok(())
}
