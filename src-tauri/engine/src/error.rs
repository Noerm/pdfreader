use thiserror::Error;

#[derive(Debug, Error)]
pub enum EngineError {
    #[error("failed to parse PDF: {0}")]
    Parse(String),
    #[error("PDF structure error: {0}")]
    Structure(String),
    /// `name` is set when the encrypted file is one of several inputs (merge).
    #[error("{}", encrypted_message(.name.as_deref()))]
    Encrypted { name: Option<String> },
    #[error("invalid primitive #{index}: {reason}")]
    InvalidPrimitive { index: usize, reason: String },
    #[error("invalid page operation #{index}: {reason}")]
    InvalidPageOp { index: usize, reason: String },
    #[error("image error: {0}")]
    Image(String),
    #[error("not supported yet: {0}")]
    Unsupported(String),
    #[error("failed to write PDF: {0}")]
    Write(String),
    #[error("invalid request: {0}")]
    InvalidRequest(String),
}

fn encrypted_message(name: Option<&str>) -> String {
    match name {
        Some(name) => format!("{name} is encrypted; encrypted PDFs are not supported for editing"),
        None => "encrypted PDFs are not supported for editing".into(),
    }
}

impl EngineError {
    /// Stable machine-readable code, forwarded to the frontend.
    pub fn code(&self) -> &'static str {
        match self {
            EngineError::Parse(_) => "PDF_PARSE",
            EngineError::Structure(_) => "PDF_STRUCTURE",
            EngineError::Encrypted { .. } => "ENCRYPTED",
            EngineError::InvalidPrimitive { .. } => "INVALID_PRIMITIVE",
            EngineError::InvalidPageOp { .. } => "INVALID_PAGE_OP",
            EngineError::Image(_) => "IMAGE",
            EngineError::Unsupported(_) => "UNSUPPORTED",
            EngineError::Write(_) => "PDF_WRITE",
            EngineError::InvalidRequest(_) => "INVALID_INPUT",
        }
    }
}

impl From<lopdf::Error> for EngineError {
    fn from(err: lopdf::Error) -> Self {
        EngineError::Structure(err.to_string())
    }
}

pub type Result<T> = std::result::Result<T, EngineError>;
