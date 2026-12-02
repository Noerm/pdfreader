//! Thin `#[tauri::command]` adapters: validate input, move heavy work to the blocking
//! pool, map errors. No PDF logic lives here — that is `pdf-engine`'s job.

pub mod compress;
pub mod document;
pub mod drafts;
pub mod export;
pub mod merge;

use crate::error::{AppError, AppResult};

/// Runs CPU/IO-heavy work off the async runtime.
pub(crate) async fn blocking<T, F>(f: F) -> AppResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> AppResult<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}
