use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::error::{AppError, AppResult};

/// An open source document. Bytes are held in memory (not memory-mapped) so the
/// file on disk is never locked and can be overwritten by "Save".
pub struct OpenDocument {
    pub path: PathBuf,
    pub bytes: Arc<Vec<u8>>,
    /// The source with form-field values applied (from pdf.js `saveDocument()`), if the user
    /// filled any fields. Export starts from this instead of `bytes`.
    form_bytes: Mutex<Option<Arc<Vec<u8>>>>,
}

impl OpenDocument {
    pub fn new(path: PathBuf, bytes: Vec<u8>) -> Self {
        OpenDocument {
            path,
            bytes: Arc::new(bytes),
            form_bytes: Mutex::new(None),
        }
    }

    pub fn set_form_bytes(&self, bytes: Vec<u8>) {
        *recover(self.form_bytes.lock()) = Some(Arc::new(bytes));
    }

    /// The bytes export should start from.
    pub fn export_source(&self) -> Arc<Vec<u8>> {
        recover(self.form_bytes.lock())
            .clone()
            .unwrap_or_else(|| self.bytes.clone())
    }
}

#[derive(Default)]
pub struct AppState {
    documents: Mutex<HashMap<String, Arc<OpenDocument>>>,
    next_id: AtomicU64,
}

impl AppState {
    pub fn insert(&self, doc: OpenDocument) -> String {
        let id = format!("doc-{}", self.next_id.fetch_add(1, Ordering::Relaxed) + 1);
        recover(self.documents.lock()).insert(id.clone(), Arc::new(doc));
        id
    }

    pub fn get(&self, id: &str) -> AppResult<Arc<OpenDocument>> {
        recover(self.documents.lock())
            .get(id)
            .cloned()
            .ok_or_else(|| AppError::DocumentNotFound(id.to_string()))
    }

    pub fn remove(&self, id: &str) {
        recover(self.documents.lock()).remove(id);
    }
}

/// A panic while holding one of these locks cannot leave the data half-updated
/// (every critical section is a single assignment), so a poisoned lock is safe to reuse.
fn recover<'a, T>(result: std::sync::LockResult<MutexGuard<'a, T>>) -> MutexGuard<'a, T> {
    result.unwrap_or_else(|poisoned| poisoned.into_inner())
}
