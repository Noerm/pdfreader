use std::path::PathBuf;

use tauri::{AppHandle, Manager};

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::fs_util::{is_sha256_hex, write_atomic};
use crate::models::DraftDocument;

pub const DRAFT_SCHEMA_VERSION: u32 = 1;

/// `$APP_DATA/drafts/<sha256>.json`. The hash is validated, so it can never escape the directory.
fn draft_path(app: &AppHandle, sha256: &str) -> AppResult<PathBuf> {
    if !is_sha256_hex(sha256) {
        return Err(AppError::InvalidInput("sha256 must be 64 lowercase hex characters".into()));
    }
    let dir = app.path().app_data_dir()?.join("drafts");
    std::fs::create_dir_all(&dir)?;
    Ok(dir.join(format!("{sha256}.json")))
}

#[tauri::command]
pub async fn save_draft(app: AppHandle, draft: DraftDocument) -> AppResult<()> {
    if draft.schema_version > DRAFT_SCHEMA_VERSION {
        return Err(AppError::InvalidInput(format!(
            "draft schema {} is newer than supported {DRAFT_SCHEMA_VERSION}",
            draft.schema_version
        )));
    }
    let path = draft_path(&app, &draft.doc_sha256)?;
    blocking(move || {
        let json = serde_json::to_vec(&draft)?;
        write_atomic(&path, &json)?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn load_draft(app: AppHandle, sha256: String) -> AppResult<Option<DraftDocument>> {
    let path = draft_path(&app, &sha256)?;
    blocking(move || match std::fs::read(&path) {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    })
    .await
}

#[tauri::command]
pub async fn delete_draft(app: AppHandle, sha256: String) -> AppResult<()> {
    let path = draft_path(&app, &sha256)?;
    blocking(move || match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    })
    .await
}
