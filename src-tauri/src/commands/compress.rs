use std::path::Path;
use std::time::Instant;

use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use super::blocking;
use super::document::inspect_loaded;
use super::merge::same_file;
use crate::error::{AppError, AppResult};
use crate::fs_util::write_atomic;
use crate::models::{Compression, CompressPayload, CompressResult, DocumentMetadata, ExportResult};
use crate::state::AppState;

const ALREADY_COMPRESSED: &str = "This file is already well compressed, so it was saved without changes.";

/// `report.pdf` → `report-compressed.pdf`.
fn default_file_name(source: &Path) -> String {
    let stem = source
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "document".into());
    format!("{stem}-compressed.pdf")
}

/// Save dialog, compress on the blocking pool, atomic write, then load the result into app
/// state. A save never makes the file bigger: if compressing does not help, the input is
/// written unchanged with a warning. Returns `None` if the user cancels.
#[tauri::command]
pub async fn compress_document(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: CompressPayload,
) -> AppResult<Option<CompressResult>> {
    let doc = state.get(&payload.doc_id)?;
    // Includes filled-in form values when the document is open in the viewer.
    let source = doc.export_source();
    let input_bytes = source.len() as u64;

    let mut dialog = app
        .dialog()
        .file()
        .add_filter("PDF documents", &["pdf"])
        .set_file_name(
            payload
                .suggested_file_name
                .clone()
                .unwrap_or_else(|| default_file_name(&doc.path)),
        );
    if let Some(dir) = doc.path.parent() {
        dialog = dialog.set_directory(dir);
    }
    let Some(target) = dialog.blocking_save_file() else { return Ok(None) };
    let target = target
        .into_path()
        .map_err(|e| AppError::InvalidInput(e.to_string()))?;
    if same_file(&doc.path, &target) {
        return Err(AppError::InvalidInput(
            "Choose a different file name — compressing never overwrites the original file.".into(),
        ));
    }

    let started = Instant::now();
    let compression = payload.compression;
    let (export, loaded, meta) = blocking(move || {
        let output = pdf_engine::compress(&source, compression)?;
        let (bytes, warnings) = if (output.bytes.len() as u64) < input_bytes {
            (output.bytes, output.warnings)
        } else {
            (source.as_ref().clone(), vec![ALREADY_COMPRESSED.to_string()])
        };
        write_atomic(&target, &bytes)?;
        let result = ExportResult {
            path: target.to_string_lossy().into_owned(),
            bytes_written: bytes.len() as u64,
            page_count: output.page_count,
            elapsed_ms: started.elapsed().as_millis() as u64,
            overwrote_source: false,
            warnings,
        };
        let (loaded, meta) = inspect_loaded(target, bytes)?;
        Ok((result, loaded, meta))
    })
    .await?;

    let doc_id = state.insert(loaded);
    Ok(Some(CompressResult {
        export,
        input_bytes,
        opened: DocumentMetadata { doc_id, ..meta },
    }))
}

/// The size `compress_document` would write at `compression`, without writing anything: the
/// real compression runs in memory. Like a save, never more than the input size.
#[tauri::command]
pub async fn estimate_compressed_size(
    state: State<'_, AppState>,
    doc_id: String,
    compression: Compression,
) -> AppResult<u64> {
    let source = state.get(&doc_id)?.export_source();
    blocking(move || {
        let output = pdf_engine::compress(&source, compression)?;
        Ok((output.bytes.len() as u64).min(source.len() as u64))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_name_appends_suffix() {
        assert_eq!(default_file_name(Path::new("/a/report.pdf")), "report-compressed.pdf");
        assert_eq!(default_file_name(Path::new("/a/my.scan.PDF")), "my.scan-compressed.pdf");
        assert_eq!(default_file_name(Path::new("")), "document-compressed.pdf");
    }
}
