//! Flatten writer: bakes primitives into the page content stream.
//!
//! The original content is wrapped as `q <original> Q` so any graphics state it leaves behind
//! cannot leak into our drawing; our operators then run in the page's default user space.

use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};

use lopdf::{Dictionary, Document, Object, ObjectId, Stream};

use crate::content::{deflate, fmt_num, hex_string, ContentBuilder};
use crate::error::Result;
use crate::image::add_image_xobject;
use crate::pdfobj::{name, real};
use crate::primitives::{BlendMode, DrawPrimitive, ImagePrimitive, StandardFont};
use crate::resources::{merge_page_resources, ResourceEntry};
use crate::text::{encode_line, wrap_lines};
use crate::writer::PageWriter;

type Resource = (String, ObjectId);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct GsKey {
    fill_alpha: u16,
    stroke_alpha: u16,
    blend: BlendMode,
}

/// Holds document-level caches so a resource used on many pages is written once.
#[derive(Default)]
pub struct FlattenWriter {
    graphics_states: HashMap<GsKey, Resource>,
    /// Keyed by (family, bold, italic).
    fonts: HashMap<(StandardFont, bool, bool), Resource>,
    images: HashMap<u64, Resource>,
}

impl FlattenWriter {
    pub fn new() -> Self {
        Self::default()
    }

    fn graphics_state(
        &mut self,
        doc: &mut Document,
        fill_alpha: f32,
        stroke_alpha: f32,
        blend: BlendMode,
    ) -> Option<Resource> {
        if fill_alpha >= 1.0 && stroke_alpha >= 1.0 && blend == BlendMode::Normal {
            return None;
        }
        let quantize = |a: f32| (a.clamp(0.0, 1.0) * 1000.0).round() as u16;
        let key = GsKey {
            fill_alpha: quantize(fill_alpha),
            stroke_alpha: quantize(stroke_alpha),
            blend,
        };
        if let Some(existing) = self.graphics_states.get(&key) {
            return Some(existing.clone());
        }
        let mut dict = Dictionary::new();
        dict.set("Type", name("ExtGState"));
        dict.set("ca", real(key.fill_alpha as f64 / 1000.0));
        dict.set("CA", real(key.stroke_alpha as f64 / 1000.0));
        dict.set(
            "BM",
            name(match blend {
                BlendMode::Normal => "Normal",
                BlendMode::Multiply => "Multiply",
            }),
        );
        let resource = (
            format!("PRXgs{}", self.graphics_states.len()),
            doc.add_object(dict),
        );
        self.graphics_states.insert(key, resource.clone());
        Some(resource)
    }

    fn font(&mut self, doc: &mut Document, font: StandardFont, bold: bool, italic: bool) -> Resource {
        let key = (font, bold, italic);
        if let Some(existing) = self.fonts.get(&key) {
            return existing.clone();
        }
        let mut dict = Dictionary::new();
        dict.set("Type", name("Font"));
        dict.set("Subtype", name("Type1"));
        dict.set("BaseFont", name(font.base_font(bold, italic)));
        dict.set("Encoding", name("WinAnsiEncoding"));
        let resource = (format!("PRXf{}", self.fonts.len()), doc.add_object(dict));
        self.fonts.insert(key, resource.clone());
        resource
    }

    fn image(&mut self, doc: &mut Document, image: &ImagePrimitive) -> Result<Resource> {
        let mut hasher = DefaultHasher::new();
        image.format.hash(&mut hasher);
        image.data.hash(&mut hasher);
        let key = hasher.finish();
        if let Some(existing) = self.images.get(&key) {
            return Ok(existing.clone());
        }
        let id = add_image_xobject(doc, image.format, &image.data)?;
        let resource = (format!("PRXim{}", self.images.len()), id);
        self.images.insert(key, resource.clone());
        Ok(resource)
    }
}

fn register(used: &mut Vec<ResourceEntry>, category: &'static str, resource: &Resource) {
    if !used.iter().any(|e| e.category == category && e.name == resource.0) {
        used.push(ResourceEntry {
            category,
            name: resource.0.clone(),
            target: resource.1,
        });
    }
}

fn rgb(c: &[f32]) -> [f64; 3] {
    [c[0] as f64, c[1] as f64, c[2] as f64]
}

impl PageWriter for FlattenWriter {
    fn write_page(
        &mut self,
        doc: &mut Document,
        page_id: ObjectId,
        primitives: &[&DrawPrimitive],
        warnings: &mut Vec<String>,
    ) -> Result<()> {
        let mut out = ContentBuilder::new();
        let mut used = Vec::new();

        for primitive in primitives {
            match primitive {
                DrawPrimitive::Rect(r) => {
                    out.raw("q");
                    let fill_alpha = r.fill_rgba.map_or(1.0, |col| col[3]);
                    let stroke = r.stroke_rgba.filter(|_| r.stroke_width > 0.0);
                    let stroke_alpha = stroke.map_or(1.0, |col| col[3]);
                    if let Some(gs) = self.graphics_state(doc, fill_alpha, stroke_alpha, r.blend_mode) {
                        register(&mut used, "ExtGState", &gs);
                        out.raw(&format!("/{} gs", gs.0));
                    }
                    if let Some(fill) = r.fill_rgba {
                        out.op(&rgb(&fill), "rg");
                    }
                    if let Some(s) = stroke {
                        out.op(&rgb(&s), "RG");
                        out.op(&[r.stroke_width], "w");
                    }
                    out.op(&[r.x, r.y, r.width, r.height], "re");
                    out.raw(match (r.fill_rgba.is_some(), stroke.is_some()) {
                        (true, true) => "B",
                        (true, false) => "f",
                        _ => "S",
                    });
                    out.raw("Q");
                }
                DrawPrimitive::Path(p) => {
                    out.raw("q");
                    if let Some(gs) = self.graphics_state(doc, 1.0, p.stroke_rgba[3], BlendMode::Normal) {
                        register(&mut used, "ExtGState", &gs);
                        out.raw(&format!("/{} gs", gs.0));
                    }
                    out.op(&rgb(&p.stroke_rgba), "RG");
                    out.op(&[p.stroke_width], "w");
                    out.op(&[p.line_cap.pdf_value() as f64], "J");
                    out.op(&[p.line_join.pdf_value() as f64], "j");
                    let (x0, y0) = p.points[0];
                    out.op(&[x0, y0], "m");
                    if p.points.len() == 1 {
                        // Zero-length segment: renders as a dot with round caps.
                        out.op(&[x0, y0], "l");
                    }
                    for &(x, y) in &p.points[1..] {
                        out.op(&[x, y], "l");
                    }
                    out.raw(if p.closed { "s" } else { "S" });
                    out.raw("Q");
                }
                DrawPrimitive::Text(t) => {
                    let font = self.font(doc, t.font_family, t.bold, t.italic);
                    register(&mut used, "Font", &font);
                    let lines = wrap_lines(&t.text, t.font_family, t.font_size, t.width, t.letter_spacing, t.bold, t.italic);
                    let first_baseline = t.y - t.font_family.ascent() * t.font_size / 1000.0;

                    out.raw("q");
                    let transformed = t.rotation != 0.0 || t.opacity < 1.0;
                    if transformed {
                        if let Some(gs) = self.graphics_state(doc, t.opacity, 1.0, BlendMode::Normal) {
                            register(&mut used, "ExtGState", &gs);
                            out.raw(&format!("/{} gs", gs.0));
                        }
                        let (sin, cos) = t.rotation.to_radians().sin_cos();
                        let r6 = |v: f64| (v * 1e6).round() / 1e6;
                        out.op(&[r6(cos), r6(sin), r6(-sin), r6(cos), t.x, t.y], "cm");
                    }
                    out.raw("BT");
                    out.raw(&format!("/{} {} Tf", font.0, fmt_num(t.font_size)));
                    out.op(&[t.font_size * t.line_height], "TL");
                    if t.letter_spacing != 0.0 {
                        out.op(&[t.letter_spacing], "Tc");
                    }
                    out.op(&rgb(&t.color_rgb), "rg");
                    if transformed {
                        out.op(&[1.0, 0.0, 0.0, 1.0, 0.0, first_baseline - t.y], "Tm");
                    } else {
                        out.op(&[1.0, 0.0, 0.0, 1.0, t.x, first_baseline], "Tm");
                    }
                    let mut replaced = Vec::new();
                    for (i, line) in lines.iter().enumerate() {
                        if i > 0 {
                            out.raw("T*");
                        }
                        let (bytes, missing) = encode_line(line);
                        replaced.extend(missing);
                        out.raw(&format!("{} Tj", hex_string(&bytes)));
                    }
                    out.raw("ET");
                    out.raw("Q");

                    if !replaced.is_empty() {
                        replaced.sort_unstable();
                        replaced.dedup();
                        let chars: String = replaced.into_iter().collect();
                        warnings.push(format!(
                            "page {}: characters not supported by {} were replaced with '?': {chars}",
                            t.page,
                            t.font_family.base_font(t.bold, t.italic)
                        ));
                    }
                }
                DrawPrimitive::Image(i) => {
                    let image = self.image(doc, i)?;
                    register(&mut used, "XObject", &image);
                    out.raw("q");
                    out.op(&[i.width, 0.0, 0.0, i.height, i.x, i.y], "cm");
                    out.raw(&format!("/{} Do", image.0));
                    out.raw("Q");
                }
            }
        }

        if out.is_empty() {
            return Ok(());
        }
        merge_page_resources(doc, page_id, &used)?;
        append_contents(doc, page_id, out.into_bytes())
    }
}

/// `/Contents` becomes `[ "q", ...original, "Q" + ours ]`. Original streams are never rewritten,
/// so streams shared between pages stay intact.
fn append_contents(doc: &mut Document, page_id: ObjectId, ours: Vec<u8>) -> Result<()> {
    let existing: Vec<Object> = match doc.get_dictionary(page_id)?.get(b"Contents") {
        Ok(Object::Reference(id)) => match doc.get_object(*id)? {
            Object::Array(items) => items.clone(),
            _ => vec![Object::Reference(*id)],
        },
        Ok(Object::Array(items)) => items.clone(),
        _ => Vec::new(),
    };

    let open = doc.add_object(Stream::new(Dictionary::new(), b"q\n".to_vec()));
    let mut body = b"\nQ\n".to_vec();
    body.extend_from_slice(&ours);
    let mut dict = Dictionary::new();
    dict.set("Filter", name("FlateDecode"));
    let close = doc.add_object(Stream::new(dict, deflate(&body)));

    let mut contents = Vec::with_capacity(existing.len() + 2);
    contents.push(Object::Reference(open));
    contents.extend(existing);
    contents.push(Object::Reference(close));
    doc.get_dictionary_mut(page_id)?
        .set("Contents", Object::Array(contents));
    Ok(())
}
