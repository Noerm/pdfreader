use serde::Serialize;

use lopdf::Document;

use crate::error::Result;
use crate::pdfobj::{effective_rotation, inherited, rect, resolve, text_string};

const US_LETTER: [f64; 4] = [0.0, 0.0, 612.0, 792.0];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageGeometry {
    /// 1-based source page number.
    pub number: u32,
    pub media_box: [f64; 4],
    /// Visible region; falls back to the media box.
    pub crop_box: [f64; 4],
    /// Effective `/Rotate`, normalized to 0/90/180/270.
    pub rotation: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentInfo {
    pub pdf_version: String,
    pub title: Option<String>,
    pub author: Option<String>,
    pub encrypted: bool,
    pub pages: Vec<PageGeometry>,
}

pub fn inspect(doc: &Document) -> Result<DocumentInfo> {
    let mut pages = Vec::new();
    for (number, id) in doc.get_pages() {
        let media_box = inherited(doc, id, b"MediaBox")?
            .and_then(|o| rect(doc, o))
            .unwrap_or(US_LETTER);
        let crop_box = inherited(doc, id, b"CropBox")?
            .and_then(|o| rect(doc, o))
            .unwrap_or(media_box);
        pages.push(PageGeometry {
            number,
            media_box,
            crop_box,
            rotation: effective_rotation(doc, id)?,
        });
    }

    let info_field = |key: &[u8]| -> Option<String> {
        let info = resolve(doc, doc.trailer.get(b"Info").ok()?).ok()?.as_dict().ok()?;
        text_string(resolve(doc, info.get(key).ok()?).ok()?).filter(|s| !s.trim().is_empty())
    };

    Ok(DocumentInfo {
        pdf_version: doc.version.clone(),
        title: info_field(b"Title"),
        author: info_field(b"Author"),
        encrypted: doc.trailer.has(b"Encrypt"),
        pages,
    })
}
