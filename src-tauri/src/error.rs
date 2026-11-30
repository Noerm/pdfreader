use serde::ser::SerializeStruct;
use serde::{Serialize, Serializer};
use thiserror::Error;

/// Every command returns `Result<T, AppError>`; the frontend receives `{ code, message }`.
#[derive(Debug, Error)]
pub enum AppError {
    #[error("file system error: {0}")]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Engine(#[from] pdf_engine::EngineError),
    #[error("document {0} is not open")]
    DocumentNotFound(String),
    #[error("file is too large ({size} bytes, limit {limit})")]
    FileTooLarge { size: u64, limit: u64 },
    #[error("invalid input: {0}")]
    InvalidInput(String),
    #[error("internal error: {0}")]
    Internal(String),
}

impl AppError {
    pub fn code(&self) -> &'static str {
        match self {
            AppError::Io(_) => "IO",
            AppError::Engine(e) => e.code(),
            AppError::DocumentNotFound(_) => "DOCUMENT_NOT_FOUND",
            AppError::FileTooLarge { .. } => "FILE_TOO_LARGE",
            AppError::InvalidInput(_) => "INVALID_INPUT",
            AppError::Internal(_) => "INTERNAL",
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut s = serializer.serialize_struct("AppError", 2)?;
        s.serialize_field("code", self.code())?;
        s.serialize_field("message", &self.to_string())?;
        s.end()
    }
}

impl From<tauri::Error> for AppError {
    fn from(err: tauri::Error) -> Self {
        AppError::Internal(err.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(err: serde_json::Error) -> Self {
        AppError::InvalidInput(err.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
