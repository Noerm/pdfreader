use std::time::Instant;

use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::fs_util::write_atomic;
use crate::models::{ExportResult, SavePdfPayload};
use crate::state::AppState;

/// Shows the native save dialog, runs the engine on the blocking pool and writes atomically.
/// Returns `None` if the user cancels.
#[tauri::command]
pub async fn export_document(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: SavePdfPayload,
) -> AppResult<Option<ExportResult>> {
    let doc = state.get(&payload.doc_id)?;

    let default_name = payload.options.suggested_file_name.clone().unwrap_or_else(|| {
        let stem = doc
            .path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "document".into());
        format!("{stem}-edited.pdf")
    });
    let mut dialog = app
        .dialog()
        .file()
        .add_filter("PDF documents", &["pdf"])
        .set_file_name(default_name);
    if let Some(dir) = doc.path.parent() {
        dialog = dialog.set_directory(dir);
    }
    let Some(target) = dialog.blocking_save_file() else { return Ok(None) };
    let target = target
        .into_path()
        .map_err(|e| AppError::InvalidInput(e.to_string()))?;

    let started = Instant::now();
    let overwrote_source = target == doc.path;
    let source = doc.export_source();
    blocking(move || {
        let output = pdf_engine::export(
            &source,
            &pdf_engine::ExportRequest {
                primitives: &payload.primitives,
                page_ops: &payload.page_ops,
                mode: payload.options.mode,
            },
        )?;
        write_atomic(&target, &output.bytes)?;
        Ok(Some(ExportResult {
            path: target.to_string_lossy().into_owned(),
            bytes_written: output.bytes.len() as u64,
            page_count: output.page_count,
            elapsed_ms: started.elapsed().as_millis() as u64,
            overwrote_source,
            warnings: output.warnings,
        }))
    })
    .await
}
