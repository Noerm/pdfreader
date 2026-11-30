//! Combines pages from several PDFs, in any order, into one new document.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use lopdf::{Dictionary, Document, Object, ObjectId};
use serde::{Deserialize, Serialize};

use crate::error::{EngineError, Result};
use crate::resources::materialize_inheritable;
use crate::used_resources::trim_page_resources;
use crate::{load, ExportOutput};

/// How hard the merged file is squeezed before it is written.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Compression {
    /// Write objects as they are.
    Off,
    /// Size reductions that never change what is rendered.
    #[default]
    Lossless,
    /// Lossless, plus moderate image recompression.
    Normal,
    /// Lossless, plus aggressive image recompression.
    Strong,
}

/// One input file. `name` is only used in messages shown to the user.
pub struct MergeSource<'a> {
    pub name: &'a str,
    pub bytes: &'a [u8],
}

/// Page `page` (1-based) of `sources[source]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct MergePage {
    pub source: usize,
    pub page: u32,
}

pub struct MergeRequest<'a> {
    pub sources: &'a [MergeSource<'a>],
    /// Output pages, in output order.
    pub pages: &'a [MergePage],
    pub compression: Compression,
}

/// Builds a new PDF from the requested pages. Each page keeps its content, resources and
/// annotations; document-level features (bookmarks, form fields) are dropped with a warning.
pub fn merge(request: &MergeRequest) -> Result<ExportOutput> {
    let referenced = validate(request)?;

    let mut out = Document::with_version("1.4");
    let mut version = (1, 4);
    let mut page_ids: BTreeMap<(usize, u32), ObjectId> = BTreeMap::new();
    let mut warnings = Vec::new();
    let mut next_id = 1;

    for &index in &referenced {
        let source = &request.sources[index];
        let mut doc = load(source.bytes).map_err(|err| match err {
            EngineError::Encrypted { .. } => EngineError::Encrypted { name: Some(source.name.to_string()) },
            EngineError::Parse(reason) => EngineError::Parse(format!("{}: {reason}", source.name)),
            other => other,
        })?;
        // lopdf's renumbering leaves references to missing objects untouched; in the merged
        // file their old numbers would point at another source's objects.
        null_dangling_refs(&mut doc);

        let wanted: Vec<u32> = request
            .pages
            .iter()
            .filter(|p| p.source == index)
            .map(|p| p.page)
            .collect();
        let source_pages = doc.get_pages();
        let count = source_pages.len() as u32;
        for &page in &wanted {
            if page < 1 || page > count {
                return Err(EngineError::InvalidRequest(format!(
                    "page {page} out of range 1..={count} in {}",
                    source.name
                )));
            }
            materialize_inheritable(&mut doc, source_pages[&page])?;
            // Shared /Resources would otherwise carry other pages' images and fonts along.
            trim_page_resources(&mut doc, source_pages[&page]);
        }

        let catalog = doc.catalog()?;
        if catalog.has(b"Outlines") || catalog.has(b"AcroForm") {
            warnings.push(format!(
                "Bookmarks and fillable form fields from {} are not carried over.",
                source.name
            ));
        }

        // Make this source's ids disjoint from everything copied so far.
        doc.renumber_objects_with(next_id);
        next_id = doc.max_id + 1;

        let source_pages = doc.get_pages();
        for &page in &wanted {
            page_ids.insert((index, page), source_pages[&page]);
        }

        let skip = tree_nodes(&doc)?;
        version = version.max(parse_version(&doc.version));
        for (id, object) in std::mem::take(&mut doc.objects) {
            if !skip.contains(&id) {
                out.objects.insert(id, object);
            }
        }
    }

    out.version = format!("{}.{}", version.0, version.1);
    out.max_id = next_id - 1;
    let pages_id = out.new_object_id();
    let mut kids = Vec::with_capacity(request.pages.len());
    for p in request.pages {
        let id = page_ids[&(p.source, p.page)];
        out.get_dictionary_mut(id)?
            .set("Parent", Object::Reference(pages_id));
        kids.push(Object::Reference(id));
    }
    let mut pages = Dictionary::new();
    pages.set("Type", Object::Name(b"Pages".to_vec()));
    pages.set("Kids", Object::Array(kids));
    pages.set("Count", Object::Integer(request.pages.len() as i64));
    out.objects.insert(pages_id, Object::Dictionary(pages));

    let kept: HashSet<ObjectId> = page_ids.values().copied().collect();
    cut_links_to_dropped_pages(&mut out, &kept)?;
    remove_annotations_of_unselected_pages(&mut out, &kept);
    detach_from_dropped_fields(&mut out, &kept);
    remove_unselected_pages(&mut out, &kept);
    // References to anything removed above (or to the sources' catalogs and page tree
    // nodes) become null rather than pointing at nothing.
    null_dangling_refs(&mut out);

    let mut catalog = Dictionary::new();
    catalog.set("Type", Object::Name(b"Catalog".to_vec()));
    catalog.set("Pages", Object::Reference(pages_id));
    let catalog_id = out.add_object(catalog);
    out.trailer.set("Root", Object::Reference(catalog_id));

    out.prune_objects();
    apply_compression(&mut out, request.compression, &mut warnings)?;

    let mut bytes = Vec::new();
    out.save_to(&mut bytes)
        .map_err(|e| EngineError::Write(e.to_string()))?;
    Ok(ExportOutput {
        bytes,
        page_count: request.pages.len() as u32,
        warnings,
    })
}

/// Checks everything that doesn't need the files parsed; returns the referenced sources.
/// Page ranges are checked once each source is loaded.
fn validate(request: &MergeRequest) -> Result<BTreeSet<usize>> {
    let invalid = |msg: String| Err(EngineError::InvalidRequest(msg));
    if request.pages.is_empty() {
        return invalid("no pages to merge".into());
    }
    let mut seen = HashSet::new();
    let mut referenced = BTreeSet::new();
    for p in request.pages {
        let Some(source) = request.sources.get(p.source) else {
            return invalid(format!("source {} out of range", p.source));
        };
        if !seen.insert((p.source, p.page)) {
            return invalid(format!("page {} of {} listed twice", p.page, source.name));
        }
        referenced.insert(p.source);
    }
    Ok(referenced)
}

/// The source's `/Catalog` and every `/Pages` node of its page tree: the merged file gets
/// its own, and leaving the old ones out keeps unrequested pages unreachable.
fn tree_nodes(doc: &Document) -> Result<HashSet<ObjectId>> {
    let catalog_id = doc.trailer.get(b"Root")?.as_reference()?;
    let mut nodes = HashSet::from([catalog_id]);
    let mut stack = vec![doc.catalog()?.get(b"Pages")?.as_reference()?];
    while let Some(id) = stack.pop() {
        if !nodes.insert(id) {
            continue; // cyclic tree
        }
        let Ok(dict) = doc.get_dictionary(id) else { continue };
        let Ok(kids) = dict.get(b"Kids").and_then(Object::as_array) else { continue };
        for kid in kids {
            let Ok(kid_id) = kid.as_reference() else { continue };
            let is_node = doc
                .get_dictionary(kid_id)
                .map(|d| d.has(b"Kids") || matches!(d.get(b"Type"), Ok(Object::Name(n)) if n == b"Pages"))
                .unwrap_or(false);
            if is_node {
                stack.push(kid_id);
            }
        }
    }
    Ok(nodes)
}

/// Where one annotation of a kept page lives, and which of its keys must go.
struct DeadLink {
    page: ObjectId,
    /// `/Annots` is an indirect array.
    annots_id: Option<ObjectId>,
    index: usize,
    /// The annotation itself is indirect.
    annot_id: Option<ObjectId>,
    keys: Vec<&'static [u8]>,
}

/// Removes `/Dest` and `/A` (GoTo) from annotations on kept pages when they lead to a page
/// that is not in the output, or to a named destination (whose name tree, in the source
/// catalog, is not carried over). The annotation and its appearance stay.
fn cut_links_to_dropped_pages(doc: &mut Document, kept: &HashSet<ObjectId>) -> Result<()> {
    let mut dead = Vec::new();
    for &page in kept {
        let Ok(annots) = doc.get_dictionary(page)?.get(b"Annots") else { continue };
        let annots_id = annots.as_reference().ok();
        let Ok(items) = deref(doc, annots).as_array() else { continue };
        for (index, item) in items.iter().enumerate() {
            let annot_id = item.as_reference().ok();
            let Ok(annot) = deref(doc, item).as_dict() else { continue };
            let mut keys: Vec<&'static [u8]> = Vec::new();
            if annot.get(b"Dest").is_ok_and(|d| is_dead_dest(doc, d, kept)) {
                keys.push(b"Dest");
            }
            if let Ok(action) = annot.get(b"A").map(|a| deref(doc, a)).and_then(Object::as_dict) {
                let goto = matches!(action.get(b"S"), Ok(Object::Name(n)) if n == b"GoTo");
                if goto && action.get(b"D").is_ok_and(|d| is_dead_dest(doc, d, kept)) {
                    keys.push(b"A");
                }
            }
            if !keys.is_empty() {
                dead.push(DeadLink { page, annots_id, index, annot_id, keys });
            }
        }
    }

    for link in dead {
        let annot = match link.annot_id {
            Some(id) => doc.get_dictionary_mut(id)?,
            None => {
                let annots = match link.annots_id {
                    Some(id) => doc.get_object_mut(id)?,
                    None => doc.get_dictionary_mut(link.page)?.get_mut(b"Annots")?,
                };
                annots.as_array_mut()?[link.index].as_dict_mut()?
            }
        };
        for key in link.keys {
            annot.remove(key);
        }
    }
    Ok(())
}

fn is_dead_dest(doc: &Document, dest: &Object, kept: &HashSet<ObjectId>) -> bool {
    match deref(doc, dest) {
        Object::Array(items) => match items.first() {
            Some(Object::Reference(page)) => !kept.contains(page),
            _ => false,
        },
        Object::Name(_) | Object::String(..) => true,
        _ => false,
    }
}

fn deref<'a>(doc: &'a Document, obj: &'a Object) -> &'a Object {
    match obj {
        Object::Reference(id) => doc.get_object(*id).unwrap_or(obj),
        other => other,
    }
}

/// Safety net: deletes every page object that is not an output page, so nothing that still
/// references one (an annotation `/P`, an action we don't inspect) can keep it, or its
/// content, alive through pruning. Such references become null.
fn remove_unselected_pages(doc: &mut Document, kept: &HashSet<ObjectId>) {
    doc.objects.retain(|id, object| kept.contains(id) || !is_page(object));
}

/// Indirect annotations listed in a page's `/Annots`.
fn annotation_ids(doc: &Document, page: ObjectId) -> Vec<ObjectId> {
    let Ok(annots) = doc.get_dictionary(page).and_then(|d| d.get(b"Annots")) else {
        return Vec::new();
    };
    match deref(doc, annots).as_array() {
        Ok(items) => items.iter().filter_map(|i| i.as_reference().ok()).collect(),
        Err(_) => Vec::new(),
    }
}

fn is_page(object: &Object) -> bool {
    object
        .as_dict()
        .is_ok_and(|d| matches!(d.get(b"Type"), Ok(Object::Name(n)) if n == b"Page"))
}

/// Deletes the annotations of pages that are not in the output (unless a kept page lists
/// them too), so form values, appearances or replies reachable from kept annotations
/// (`/Parent`, `/IRT`, `/Popup`, field `/Kids`) cannot carry them along.
fn remove_annotations_of_unselected_pages(doc: &mut Document, kept: &HashSet<ObjectId>) {
    let on_kept: HashSet<ObjectId> = kept.iter().flat_map(|&p| annotation_ids(doc, p)).collect();
    let doomed: Vec<ObjectId> = doc
        .objects
        .iter()
        .filter(|(id, object)| !kept.contains(id) && is_page(object))
        .flat_map(|(&id, _)| annotation_ids(doc, id))
        .filter(|id| !on_kept.contains(id))
        .collect();
    for id in doomed {
        doc.objects.remove(&id);
    }
}

/// Kept widgets still point (`/Parent`) into their source's field hierarchy, whose `/Kids`
/// list fields and widgets of every page. Trims each ancestor's `/Kids` to the branches that
/// lead to a kept annotation, so the rest of the form becomes unreachable and is pruned.
fn detach_from_dropped_fields(doc: &mut Document, kept: &HashSet<ObjectId>) {
    let mut alive: HashSet<ObjectId> = HashSet::new();
    let mut ancestors = Vec::new();
    for &page in kept {
        for annot in annotation_ids(doc, page) {
            alive.insert(annot);
            let mut current = annot;
            for _ in 0..64 {
                let parent = doc
                    .get_dictionary(current)
                    .and_then(|d| d.get(b"Parent"))
                    .and_then(Object::as_reference);
                match parent {
                    Ok(parent) if !kept.contains(&parent) && alive.insert(parent) => {
                        ancestors.push(parent);
                        current = parent;
                    }
                    _ => break,
                }
            }
        }
    }
    for id in ancestors {
        // `/Kids` may be a direct array or a reference to one.
        let kids_id = match doc.get_dictionary(id).and_then(|d| d.get(b"Kids")) {
            Ok(Object::Reference(kids_id)) => Some(*kids_id),
            _ => None,
        };
        let kids = match kids_id {
            Some(kids_id) => doc.get_object_mut(kids_id),
            None => doc.get_dictionary_mut(id).and_then(|d| d.get_mut(b"Kids")),
        };
        if let Ok(Object::Array(kids)) = kids {
            kids.retain(|kid| kid.as_reference().is_ok_and(|kid| alive.contains(&kid)));
        }
    }
}

/// Replaces every reference to an object the document doesn't have with `null`.
fn null_dangling_refs(doc: &mut Document) {
    fn visit(object: &mut Object, present: &HashSet<ObjectId>) {
        match object {
            Object::Reference(id) if !present.contains(id) => *object = Object::Null,
            Object::Array(items) => items.iter_mut().for_each(|i| visit(i, present)),
            Object::Dictionary(dict) => dict.iter_mut().for_each(|(_, v)| visit(v, present)),
            Object::Stream(stream) => stream.dict.iter_mut().for_each(|(_, v)| visit(v, present)),
            _ => {}
        }
    }
    let present: HashSet<ObjectId> = doc.objects.keys().copied().collect();
    for object in doc.objects.values_mut() {
        visit(object, &present);
    }
}

fn parse_version(version: &str) -> (u32, u32) {
    let mut parts = version.trim().splitn(2, '.');
    let major = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1);
    let minor = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    (major, minor)
}

/// The single place compression levels plug in. Normal and Strong re-encode images first,
/// so the lossless pass then prunes nothing they still need and leaves their JPEGs alone.
fn apply_compression(doc: &mut Document, level: Compression, warnings: &mut Vec<String>) -> Result<()> {
    match level {
        Compression::Off => return Ok(()),
        Compression::Lossless => {}
        Compression::Normal => crate::compress::recompress_images(doc, 75, 150.0, warnings),
        Compression::Strong => crate::compress::recompress_images(doc, 50, 100.0, warnings),
    }
    crate::compress::lossless(doc);
    Ok(())
}
