//! Combines pages from several PDFs, in any order, into one new document.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use lopdf::{Dictionary, Document, Object, ObjectId};
use serde::{Deserialize, Serialize};

use crate::error::{EngineError, Result};
use crate::resources::materialize_inheritable;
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

fn parse_version(version: &str) -> (u32, u32) {
    let mut parts = version.trim().splitn(2, '.');
    let major = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1);
    let minor = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    (major, minor)
}

/// The single place compression levels plug in.
// TODO(merge task 2/3): Lossless (stream/object compaction) and Normal/Strong (image
// recompression) are filled in by later tasks; until then every level behaves like Off.
fn apply_compression(_doc: &mut Document, level: Compression, _warnings: &mut Vec<String>) -> Result<()> {
    match level {
        Compression::Off | Compression::Lossless | Compression::Normal | Compression::Strong => Ok(()),
    }
}
