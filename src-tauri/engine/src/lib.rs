//! `pdf-engine`: applies the canonical drawing primitives and page operations to PDF bytes.
//!
//! Pure Rust, no Tauri dependency — callable from the app, tests, benches or a future CLI.

mod annots;
mod compress;
mod content;
mod error;
mod flatten;
mod fonts;
mod image;
mod image_codec;
mod inspect;
mod merge;
mod page_ops;
mod pdfobj;
mod primitives;
mod resources;
mod text;
mod truetype;
mod used_resources;
mod writer;

use std::collections::BTreeMap;

use lopdf::Document;

pub use error::{EngineError, Result};
pub use inspect::{DocumentInfo, PageGeometry};
pub use compress::compress;
pub use merge::*;
pub use primitives::*;
pub use text::{encode_winansi, wrap_lines};
pub use writer::{ExportMode, PageWriter};

pub struct ExportRequest<'a> {
    pub primitives: &'a [DrawPrimitive],
    pub page_ops: &'a [PageOp],
    pub mode: ExportMode,
}

#[derive(Debug)]
pub struct ExportOutput {
    pub bytes: Vec<u8>,
    pub page_count: u32,
    /// Non-fatal issues to show the user (e.g. replaced characters).
    pub warnings: Vec<String>,
}

/// Parses PDF bytes, refusing encrypted documents.
pub fn load(bytes: &[u8]) -> Result<Document> {
    let doc = Document::load_mem(bytes).map_err(|e| EngineError::Parse(e.to_string()))?;
    if doc.trailer.has(b"Encrypt") {
        return Err(EngineError::Encrypted { name: None });
    }
    Ok(doc)
}

/// Reads metadata and page geometry. Encrypted documents are reported, not rejected.
pub fn inspect_bytes(bytes: &[u8]) -> Result<DocumentInfo> {
    let doc = Document::load_mem(bytes).map_err(|e| EngineError::Parse(e.to_string()))?;
    inspect::inspect(&doc)
}

/// Draws all primitives (on their source pages), then applies page ops in order.
pub fn export(input: &[u8], request: &ExportRequest) -> Result<ExportOutput> {
    let mut doc = load(input)?;
    let source_pages = doc.get_pages();
    let page_count = source_pages.len() as u32;

    let mut by_page: BTreeMap<u32, Vec<&DrawPrimitive>> = BTreeMap::new();
    for (index, primitive) in request.primitives.iter().enumerate() {
        primitive.validate(index, page_count)?;
        by_page.entry(primitive.page()).or_default().push(primitive);
    }

    let mut writer: Box<dyn PageWriter> = match request.mode {
        ExportMode::Flatten => Box::new(flatten::FlattenWriter::new()),
        ExportMode::Annotations => Box::new(annots::AnnotationWriter),
    };
    let mut warnings = Vec::new();
    for (page, primitives) in &by_page {
        writer.write_page(&mut doc, source_pages[page], primitives, &mut warnings)?;
    }

    if page_ops::apply(&mut doc, &source_pages, request.page_ops)? {
        doc.prune_objects();
    }

    let final_count = doc.get_pages().len() as u32;
    let mut bytes = Vec::with_capacity(input.len() + input.len() / 8);
    // We write one complete file with a fresh xref, so pointers to the input's earlier
    // revisions (incremental updates, e.g. from filling a form) would point into garbage.
    doc.trailer.remove(b"Prev");
    doc.trailer.remove(b"XRefStm");
    doc.save_to(&mut bytes)
        .map_err(|e| EngineError::Write(e.to_string()))?;
    Ok(ExportOutput {
        bytes,
        page_count: final_count,
        warnings,
    })
}
