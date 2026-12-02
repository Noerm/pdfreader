use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use super::blocking;
use super::document::{inspect_loaded, open_path};
use crate::error::{AppError, AppResult};
use crate::fs_util::write_atomic;
use crate::models::{DocumentMetadata, ExportResult, MergePayload, MergeResult, PickFailure, PickMergeResult};
use crate::state::AppState;

/// Native multi-file picker. Files that fail to open are skipped and reported in `failed`;
/// both lists are empty when cancelled.
#[tauri::command]
pub async fn pick_merge_files(app: AppHandle, state: State<'_, AppState>) -> AppResult<PickMergeResult> {
    let picked = app
        .dialog()
        .file()
        .add_filter("PDF documents", &["pdf"])
        .blocking_pick_files();
    let mut result = PickMergeResult { opened: Vec::new(), failed: Vec::new() };
    for file in picked.unwrap_or_default() {
        let path = match file.into_path() {
            Ok(p) => p,
            Err(err) => {
                result.failed.push(PickFailure { name: "a selected file".into(), message: err.to_string() });
                continue;
            }
        };
        match open_path(&state, path.clone()).await {
            Ok(meta) => result.opened.push(meta),
            Err(err) => result.failed.push(PickFailure { name: display_name(&path), message: err.to_string() }),
        }
    }
    Ok(result)
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}

/// Maps each doc id to its index in a deduplicated list, in first-appearance order.
fn dedupe_sources<'a>(ids: impl Iterator<Item = &'a str>) -> (Vec<String>, Vec<usize>) {
    let mut order: Vec<String> = Vec::new();
    let mut index: HashMap<&str, usize> = HashMap::new();
    let mut mapped = Vec::new();
    for id in ids {
        let i = *index.entry(id).or_insert_with(|| {
            order.push(id.to_string());
            order.len() - 1
        });
        mapped.push(i);
    }
    (order, mapped)
}

pub(super) fn same_file(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(x), Ok(y)) => x == y,
        _ => a == b,
    }
}

/// Save dialog, merge on the blocking pool, atomic write, then load the result into app state.
/// Returns `None` if the user cancels.
#[tauri::command]
pub async fn merge_documents(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: MergePayload,
) -> AppResult<Option<MergeResult>> {
    if payload.pages.is_empty() {
        return Err(AppError::InvalidInput("no pages to merge".into()));
    }
    let (ids, page_sources) = dedupe_sources(payload.pages.iter().map(|p| p.doc_id.as_str()));
    let docs = ids.iter().map(|id| state.get(id)).collect::<AppResult<Vec<_>>>()?;
    let sources: Vec<(String, Arc<Vec<u8>>)> = docs
        .iter()
        .map(|d| {
            let name = d
                .path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            (name, d.export_source())
        })
        .collect();
    let input_bytes: u64 = sources.iter().map(|(_, b)| b.len() as u64).sum();

    let mut dialog = app
        .dialog()
        .file()
        .add_filter("PDF documents", &["pdf"])
        .set_file_name(payload.suggested_file_name.clone().unwrap_or_else(|| "merged.pdf".into()));
    if let Some(dir) = docs[0].path.parent() {
        dialog = dialog.set_directory(dir);
    }
    let Some(target) = dialog.blocking_save_file() else { return Ok(None) };
    let target = target
        .into_path()
        .map_err(|e| AppError::InvalidInput(e.to_string()))?;

    if docs.iter().any(|d| same_file(&d.path, &target)) {
        return Err(AppError::InvalidInput(
            "Choose a different file name — merging never overwrites one of the files being merged.".into(),
        ));
    }

    let started = Instant::now();
    let pages: Vec<pdf_engine::MergePage> = payload
        .pages
        .iter()
        .zip(&page_sources)
        .map(|(p, &source)| pdf_engine::MergePage { source, page: p.page })
        .collect();
    let compression = payload.compression;

    let (export, doc, meta) = blocking(move || {
        let merge_sources: Vec<pdf_engine::MergeSource> = sources
            .iter()
            .map(|(name, bytes)| pdf_engine::MergeSource { name, bytes })
            .collect();
        let output = pdf_engine::merge(&pdf_engine::MergeRequest {
            sources: &merge_sources,
            pages: &pages,
            compression,
        })?;
        write_atomic(&target, &output.bytes)?;
        let result = ExportResult {
            path: target.to_string_lossy().into_owned(),
            bytes_written: output.bytes.len() as u64,
            page_count: output.page_count,
            elapsed_ms: started.elapsed().as_millis() as u64,
            overwrote_source: false,
            warnings: output.warnings,
        };
        let (doc, meta) = inspect_loaded(target, output.bytes)?;
        Ok((result, doc, meta))
    })
    .await?;

    let doc_id = state.insert(doc);
    Ok(Some(MergeResult {
        export,
        input_bytes,
        opened: DocumentMetadata { doc_id, ..meta },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dedupes_in_first_appearance_order() {
        let (ids, mapped) = dedupe_sources(["b", "a", "b", "c", "a"].into_iter());
        assert_eq!(ids, ["b", "a", "c"]);
        assert_eq!(mapped, [0, 1, 0, 2, 1]);
    }
}
