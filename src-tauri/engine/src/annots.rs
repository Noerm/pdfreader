//! `/Annot` export (post-MVP). Planned mapping, each with an `/AP /N` appearance stream generated
//! by the same code as the flatten writer so other viewers render identical pixels:
//!
//! | Primitive                     | `/Subtype`  | Key entries                                   |
//! |-------------------------------|-------------|-----------------------------------------------|
//! | rect + `multiply` blend       | `Highlight` | `/QuadPoints`, `/C`, `/CA`                    |
//! | rect                          | `Square`    | `/Rect`, `/C`, `/IC`, `/BS`                   |
//! | path                          | `Ink`       | `/InkList`, `/C`, `/BS`                       |
//! | text                          | `FreeText`  | `/DA`, `/Contents`, `/RC`                     |
//! | image                         | `Stamp`     | `/AP` holding the image XObject               |

use lopdf::{Document, ObjectId};

use crate::error::{EngineError, Result};
use crate::primitives::DrawPrimitive;
use crate::writer::PageWriter;

#[derive(Default)]
pub struct AnnotationWriter;

impl PageWriter for AnnotationWriter {
    fn write_page(
        &mut self,
        _doc: &mut Document,
        _page_id: ObjectId,
        _primitives: &[&DrawPrimitive],
        _warnings: &mut Vec<String>,
    ) -> Result<()> {
        Err(EngineError::Unsupported("annotation export mode".into()))
    }
}
