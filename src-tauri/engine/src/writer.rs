use lopdf::{Document, ObjectId};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::primitives::DrawPrimitive;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportMode {
    /// Bake primitives into `/Contents` (MVP; identical in every viewer).
    #[default]
    Flatten,
    /// Emit primitives as `/Annot` dictionaries (editable in other viewers).
    Annotations,
}

/// Writes one page's primitives into the document. Implementations may keep
/// document-level caches (fonts, graphics states, images) across pages.
pub trait PageWriter {
    fn write_page(
        &mut self,
        doc: &mut Document,
        page_id: ObjectId,
        primitives: &[&DrawPrimitive],
        warnings: &mut Vec<String>,
    ) -> Result<()>;
}
