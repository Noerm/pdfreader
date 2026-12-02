//! IPC DTOs. Mirrored 1:1 in `src/ipc/types.ts` — change both together.

use serde::{Deserialize, Serialize};

pub use pdf_engine::{Compression, DrawPrimitive, ExportMode, PageOp};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageInfo {
    /// 1-based source page number — the stable page identity used by all primitives.
    pub number: u32,
    /// Size of the visible (crop) box in points, before rotation.
    pub width_pt: f64,
    pub height_pt: f64,
    pub rotation: i32,
    pub media_box: [f64; 4],
    pub crop_box: [f64; 4],
}

impl From<pdf_engine::PageGeometry> for PageInfo {
    fn from(g: pdf_engine::PageGeometry) -> Self {
        PageInfo {
            number: g.number,
            width_pt: g.crop_box[2] - g.crop_box[0],
            height_pt: g.crop_box[3] - g.crop_box[1],
            rotation: g.rotation,
            media_box: g.media_box,
            crop_box: g.crop_box,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentMetadata {
    pub doc_id: String,
    pub file_name: String,
    pub sha256: String,
    pub file_size_bytes: u64,
    pub pdf_version: String,
    pub title: Option<String>,
    pub author: Option<String>,
    /// Encrypted documents can be viewed but not exported.
    pub encrypted: bool,
    pub page_count: u32,
    pub pages: Vec<PageInfo>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    #[serde(default)]
    pub mode: ExportMode,
    /// Pre-filled name in the save dialog; defaults to `<source>-edited.pdf`.
    #[serde(default)]
    pub suggested_file_name: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavePdfPayload {
    pub doc_id: String,
    #[serde(default)]
    pub primitives: Vec<DrawPrimitive>,
    #[serde(default)]
    pub page_ops: Vec<PageOp>,
    #[serde(default)]
    pub options: ExportOptions,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub path: String,
    pub bytes_written: u64,
    pub page_count: u32,
    pub elapsed_ms: u64,
    /// True when the user saved over the open source file; the frontend should reopen it.
    pub overwrote_source: bool,
    pub warnings: Vec<String>,
}

/// A picked file that could not be opened.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickFailure {
    pub name: String,
    pub message: String,
}

/// `pick_merge_files`: the files opened, and those that failed. Both empty when cancelled.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickMergeResult {
    pub opened: Vec<DocumentMetadata>,
    pub failed: Vec<PickFailure>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergePageRef {
    pub doc_id: String,
    /// 1-based page number within that document.
    pub page: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergePayload {
    pub pages: Vec<MergePageRef>,
    #[serde(default)]
    pub compression: Compression,
    #[serde(default)]
    pub suggested_file_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeResult {
    #[serde(flatten)]
    pub export: ExportResult,
    pub input_bytes: u64,
    /// The merged file, already loaded into the app state.
    pub opened: DocumentMetadata,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressPayload {
    pub doc_id: String,
    #[serde(default)]
    pub compression: Compression,
    #[serde(default)]
    pub suggested_file_name: Option<String>,
}

/// Same shape as a merge result: sizes before and after, and the saved file already loaded.
pub type CompressResult = MergeResult;

/// Autosaved working state. `annotations` are tool-owned JSON the backend never interprets.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftDocument {
    pub schema_version: u32,
    pub doc_sha256: String,
    pub updated_at_ms: u64,
    pub annotations: Vec<serde_json::Value>,
    #[serde(default)]
    pub page_ops: Vec<PageOp>,
}
