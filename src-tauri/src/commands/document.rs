use std::path::PathBuf;

use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::fs_util::sha256_hex;
use crate::models::{DocumentMetadata, PageInfo};
use crate::state::{AppState, OpenDocument};

/// Hard cap; the MVP performance target is 150 MB.
const MAX_FILE_BYTES: u64 = 512 * 1024 * 1024;

pub const DOCUMENT_OPENED_EVENT: &str = "document-opened";

/// Shows the native picker. Returns `None` if the user cancels.
#[tauri::command]
pub async fn open_document(app: AppHandle, state: State<'_, AppState>) -> AppResult<Option<DocumentMetadata>> {
    let picked = app
        .dialog()
        .file()
        .add_filter("PDF documents", &["pdf"])
        .blocking_pick_file();
    let Some(file) = picked else { return Ok(None) };
    let path = file
        .into_path()
        .map_err(|e| AppError::InvalidInput(e.to_string()))?;
    open_path(&state, path).await.map(Some)
}

/// Raw bytes for pdf.js. Sent as a binary IPC body (arrives as `ArrayBuffer`), not JSON.
#[tauri::command]
pub fn read_document_bytes(state: State<'_, AppState>, doc_id: String) -> AppResult<Response> {
    let doc = state.get(&doc_id)?;
    Ok(Response::new(doc.bytes.as_ref().clone()))
}

/// Receives the document with filled-in form values (pdf.js `saveDocument()` output) as a raw
/// binary body, with the target in the `x-doc-id` header. Export then starts from these bytes.
#[tauri::command]
pub fn set_form_bytes(state: State<'_, AppState>, request: Request<'_>) -> AppResult<()> {
    let doc_id = request
        .headers()
        .get("x-doc-id")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| AppError::InvalidInput("missing x-doc-id header".into()))?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::InvalidInput("expected a binary body".into()));
    };
    if bytes.len() as u64 > MAX_FILE_BYTES || !bytes.starts_with(b"%PDF-") {
        return Err(AppError::InvalidInput("body is not a PDF within the size limit".into()));
    }
    state.get(doc_id)?.set_form_bytes(bytes.clone());
    Ok(())
}

#[tauri::command]
pub fn close_document(state: State<'_, AppState>, doc_id: String) {
    state.remove(&doc_id);
}

/// Opens PDFs dropped on the window. Paths come from the OS event, never from the webview.
pub fn handle_dropped_files(app: AppHandle, paths: Vec<PathBuf>) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        for path in paths {
            let is_pdf = path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"));
            if !is_pdf {
                continue;
            }
            match open_path(&state, path).await {
                Ok(meta) => {
                    let _ = app.emit(DOCUMENT_OPENED_EVENT, meta);
                }
                Err(err) => eprintln!("failed to open dropped file: {err}"),
            }
        }
    });
}

pub(crate) async fn open_path(state: &AppState, path: PathBuf) -> AppResult<DocumentMetadata> {
    let (doc, meta) = blocking(move || read_and_inspect(path)).await?;
    let doc_id = state.insert(doc);
    Ok(DocumentMetadata { doc_id, ..meta })
}

fn read_and_inspect(path: PathBuf) -> AppResult<(OpenDocument, DocumentMetadata)> {
    let size = std::fs::metadata(&path)?.len();
    if size > MAX_FILE_BYTES {
        return Err(AppError::FileTooLarge { size, limit: MAX_FILE_BYTES });
    }
    let bytes = std::fs::read(&path)?;
    inspect_loaded(path, bytes)
}

/// Inspects bytes already in memory (read from, or just written to, `path`).
pub(crate) fn inspect_loaded(path: PathBuf, bytes: Vec<u8>) -> AppResult<(OpenDocument, DocumentMetadata)> {
    let size = bytes.len() as u64;
    let sha256 = sha256_hex(&bytes);
    let info = pdf_engine::inspect_bytes(&bytes)?;

    let meta = DocumentMetadata {
        doc_id: String::new(),
        file_name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        sha256,
        file_size_bytes: size,
        pdf_version: info.pdf_version,
        title: info.title,
        author: info.author,
        encrypted: info.encrypted,
        page_count: info.pages.len() as u32,
        pages: info.pages.into_iter().map(PageInfo::from).collect(),
    };
    Ok((OpenDocument::new(path, bytes), meta))
}
