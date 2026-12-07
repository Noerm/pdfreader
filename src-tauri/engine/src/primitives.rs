//! The canonical primitive contract shared with the frontend (`src/plugins/primitives.ts`).
//!
//! All coordinates are PDF user-space points (72 per inch, origin bottom-left, y up) of the
//! *unrotated* page. `page` is always the 1-based page number in the **source** document.

use serde::{Deserialize, Serialize};

use crate::error::{EngineError, Result};

pub type Rgba = [f32; 4];
pub type Rgb = [f32; 3];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BlendMode {
    #[default]
    Normal,
    Multiply,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LineCap {
    Butt,
    #[default]
    Round,
    Square,
}

impl LineCap {
    pub fn pdf_value(self) -> u8 {
        match self {
            LineCap::Butt => 0,
            LineCap::Round => 1,
            LineCap::Square => 2,
        }
    }
}

/// How stroked path corners are joined. Default `Round` (what every path used before this existed).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LineJoin {
    Miter,
    #[default]
    Round,
    Bevel,
}

impl LineJoin {
    pub fn pdf_value(self) -> u8 {
        match self {
            LineJoin::Miter => 0,
            LineJoin::Round => 1,
            LineJoin::Bevel => 2,
        }
    }
}

/// Base-14 fonts supported without embedding. WinAnsi (Latin-1) text only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StandardFont {
    #[default]
    Helvetica,
    Courier,
    Times,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ImageFormat {
    Png,
    Jpeg,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RectPrimitive {
    pub page: u32,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub fill_rgba: Option<Rgba>,
    #[serde(default)]
    pub stroke_rgba: Option<Rgba>,
    #[serde(default)]
    pub stroke_width: f64,
    #[serde(default)]
    pub blend_mode: BlendMode,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PathPrimitive {
    pub page: u32,
    pub points: Vec<(f64, f64)>,
    pub stroke_rgba: Rgba,
    pub stroke_width: f64,
    #[serde(default)]
    pub line_cap: LineCap,
    #[serde(default)]
    pub line_join: LineJoin,
    #[serde(default)]
    pub closed: bool,
}

/// `(x, y)` is the **top-left** corner of the text box; text wraps to `width`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextPrimitive {
    pub page: u32,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub text: String,
    #[serde(default)]
    pub font_family: StandardFont,
    pub font_size: f64,
    pub color_rgb: Rgb,
    /// Multiplier of `font_size`.
    #[serde(default = "default_line_height")]
    pub line_height: f64,
    /// Extra points after every character (PDF `Tc`). Used to line text up with printed boxes.
    #[serde(default)]
    pub letter_spacing: f64,
    /// Selects the Bold / Oblique variant of the base-14 font.
    #[serde(default)]
    pub bold: bool,
    #[serde(default)]
    pub italic: bool,
    /// Degrees counter-clockwise about the anchor `(x, y)`.
    #[serde(default)]
    pub rotation: f64,
    /// Fill opacity, 0..=1.
    #[serde(default = "default_opacity")]
    pub opacity: f32,
}

fn default_opacity() -> f32 {
    1.0
}

fn default_line_height() -> f64 {
    1.2
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagePrimitive {
    pub page: u32,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(rename = "dataBase64", with = "base64_bytes")]
    pub data: Vec<u8>,
    pub format: ImageFormat,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DrawPrimitive {
    Rect(RectPrimitive),
    Path(PathPrimitive),
    Text(TextPrimitive),
    Image(ImagePrimitive),
}

/// Structural page operations, applied in order **after** drawing.
/// `rotate`/`delete` reference source page numbers; `reorder` uses 1-based current positions.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum PageOp {
    Rotate { page: u32, degrees: i32 },
    Delete { page: u32 },
    Reorder { from: u32, to: u32 },
}

const MAX_COORD: f64 = 1.0e5;

impl DrawPrimitive {
    pub fn page(&self) -> u32 {
        match self {
            DrawPrimitive::Rect(p) => p.page,
            DrawPrimitive::Path(p) => p.page,
            DrawPrimitive::Text(p) => p.page,
            DrawPrimitive::Image(p) => p.page,
        }
    }

    pub fn validate(&self, index: usize, page_count: u32) -> Result<()> {
        let fail = |reason: String| EngineError::InvalidPrimitive { index, reason };
        let page = self.page();
        if page < 1 || page > page_count {
            return Err(fail(format!("page {page} out of range 1..={page_count}")));
        }
        let coord = |name: &str, v: f64| -> Result<()> {
            if v.is_finite() && v.abs() <= MAX_COORD {
                Ok(())
            } else {
                Err(fail(format!("{name} must be a finite number within ±{MAX_COORD}")))
            }
        };
        let positive = |name: &str, v: f64| -> Result<()> {
            coord(name, v)?;
            if v > 0.0 {
                Ok(())
            } else {
                Err(fail(format!("{name} must be > 0")))
            }
        };
        let color = |name: &str, c: &[f32]| -> Result<()> {
            if c.iter().all(|v| v.is_finite() && (0.0..=1.0).contains(v)) {
                Ok(())
            } else {
                Err(fail(format!("{name} components must be within 0..=1")))
            }
        };

        match self {
            DrawPrimitive::Rect(r) => {
                coord("x", r.x)?;
                coord("y", r.y)?;
                positive("width", r.width)?;
                positive("height", r.height)?;
                if let Some(c) = &r.fill_rgba {
                    color("fillRgba", &c[..])?;
                }
                if let Some(c) = &r.stroke_rgba {
                    color("strokeRgba", &c[..])?;
                    positive("strokeWidth", r.stroke_width)?;
                }
                if r.fill_rgba.is_none() && r.stroke_rgba.is_none() {
                    return Err(fail("rect needs fillRgba and/or strokeRgba".into()));
                }
            }
            DrawPrimitive::Path(p) => {
                if p.points.is_empty() {
                    return Err(fail("path needs at least one point".into()));
                }
                for (x, y) in &p.points {
                    coord("point.x", *x)?;
                    coord("point.y", *y)?;
                }
                color("strokeRgba", &p.stroke_rgba[..])?;
                positive("strokeWidth", p.stroke_width)?;
            }
            DrawPrimitive::Text(t) => {
                coord("x", t.x)?;
                coord("y", t.y)?;
                positive("width", t.width)?;
                if !(1.0..=500.0).contains(&t.font_size) {
                    return Err(fail("fontSize must be within 1..=500".into()));
                }
                if !(0.5..=5.0).contains(&t.line_height) {
                    return Err(fail("lineHeight must be within 0.5..=5".into()));
                }
                if !(-10.0..=100.0).contains(&t.letter_spacing) {
                    return Err(fail("letterSpacing must be within -10..=100".into()));
                }
                color("colorRgb", &t.color_rgb[..])?;
                if !t.rotation.is_finite() || t.rotation.abs() > 360.0 {
                    return Err(fail("rotation must be within ±360".into()));
                }
                if !(0.0..=1.0).contains(&t.opacity) {
                    return Err(fail("opacity must be within 0..=1".into()));
                }
            }
            DrawPrimitive::Image(i) => {
                coord("x", i.x)?;
                coord("y", i.y)?;
                positive("width", i.width)?;
                positive("height", i.height)?;
                if i.data.is_empty() {
                    return Err(fail("image data is empty".into()));
                }
            }
        }
        Ok(())
    }
}

mod base64_bytes {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(bytes: &[u8], s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&STANDARD.encode(bytes))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
        let text = String::deserialize(d)?;
        STANDARD.decode(text.as_bytes()).map_err(serde::de::Error::custom)
    }
}
