//! Converts PNG/JPEG bytes into PDF image XObjects (PNG alpha → `/SMask`).

use std::io::Cursor;

use lopdf::{Dictionary, Document, Object, ObjectId, Stream};

use crate::content::deflate;
use crate::error::{EngineError, Result};
use crate::pdfobj::name;
use crate::primitives::ImageFormat;

const MAX_PIXELS: u64 = 50_000_000;

/// Adds the image (and its soft mask, if any) to the document and returns the XObject id.
pub fn add_image_xobject(doc: &mut Document, format: ImageFormat, bytes: &[u8]) -> Result<ObjectId> {
    match format {
        ImageFormat::Png => add_png(doc, bytes),
        ImageFormat::Jpeg => add_jpeg(doc, bytes),
    }
}

fn image_dict(width: u32, height: u32, color_space: &str, filter: &str) -> Dictionary {
    let mut dict = Dictionary::new();
    dict.set("Type", name("XObject"));
    dict.set("Subtype", name("Image"));
    dict.set("Width", Object::Integer(width as i64));
    dict.set("Height", Object::Integer(height as i64));
    dict.set("ColorSpace", name(color_space));
    dict.set("BitsPerComponent", Object::Integer(8));
    dict.set("Filter", name(filter));
    dict
}

fn check_size(width: u32, height: u32) -> Result<()> {
    if width == 0 || height == 0 || width as u64 * height as u64 > MAX_PIXELS {
        return Err(EngineError::Image(format!("unsupported image size {width}x{height}")));
    }
    Ok(())
}

fn add_png(doc: &mut Document, bytes: &[u8]) -> Result<ObjectId> {
    let image_err = |e: png::DecodingError| EngineError::Image(e.to_string());
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().map_err(image_err)?;
    let mut buf = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buf).map_err(image_err)?;
    buf.truncate(info.buffer_size());
    check_size(info.width, info.height)?;

    let (color_space, channels, has_alpha) = match info.color_type {
        png::ColorType::Grayscale => ("DeviceGray", 1, false),
        png::ColorType::GrayscaleAlpha => ("DeviceGray", 1, true),
        png::ColorType::Rgb => ("DeviceRGB", 3, false),
        png::ColorType::Rgba => ("DeviceRGB", 3, true),
        png::ColorType::Indexed => {
            return Err(EngineError::Image("indexed PNG was not expanded".into()))
        }
    };

    let (color, alpha) = if has_alpha {
        let stride = channels + 1;
        let mut color = Vec::with_capacity(buf.len() / stride * channels);
        let mut alpha = Vec::with_capacity(buf.len() / stride);
        for px in buf.chunks_exact(stride) {
            color.extend_from_slice(&px[..channels]);
            alpha.push(px[channels]);
        }
        let opaque = alpha.iter().all(|&a| a == 255);
        (color, if opaque { None } else { Some(alpha) })
    } else {
        (buf, None)
    };

    let mut dict = image_dict(info.width, info.height, color_space, "FlateDecode");
    if let Some(alpha) = alpha {
        let mask = Stream::new(
            image_dict(info.width, info.height, "DeviceGray", "FlateDecode"),
            deflate(&alpha),
        );
        let mask_id = doc.add_object(mask);
        dict.set("SMask", Object::Reference(mask_id));
    }
    Ok(doc.add_object(Stream::new(dict, deflate(&color))))
}

fn add_jpeg(doc: &mut Document, bytes: &[u8]) -> Result<ObjectId> {
    let (width, height, components) = jpeg_info(bytes)?;
    check_size(width, height)?;
    let color_space = match components {
        1 => "DeviceGray",
        3 => "DeviceRGB",
        4 => "DeviceCMYK",
        n => return Err(EngineError::Image(format!("unsupported JPEG component count {n}"))),
    };
    // JPEG data is embedded as-is; PDF viewers decode DCT natively.
    let dict = image_dict(width, height, color_space, "DCTDecode");
    Ok(doc.add_object(Stream::new(dict, bytes.to_vec())))
}

/// Reads (width, height, components) from the first SOF marker.
pub fn jpeg_info(b: &[u8]) -> Result<(u32, u32, u8)> {
    let bad = || EngineError::Image("invalid JPEG".into());
    if b.len() < 4 || b[0] != 0xFF || b[1] != 0xD8 {
        return Err(bad());
    }
    let mut i = 2;
    while i + 4 <= b.len() {
        if b[i] != 0xFF {
            return Err(bad());
        }
        let marker = b[i + 1];
        if marker == 0xFF {
            i += 1;
            continue;
        }
        if marker == 0x01 || (0xD0..=0xD8).contains(&marker) {
            i += 2;
            continue;
        }
        let len = u16::from_be_bytes([b[i + 2], b[i + 3]]) as usize;
        if len < 2 {
            return Err(bad());
        }
        let is_sof = (0xC0..=0xCF).contains(&marker) && !matches!(marker, 0xC4 | 0xC8 | 0xCC);
        if is_sof {
            if i + 10 > b.len() {
                return Err(bad());
            }
            let height = u16::from_be_bytes([b[i + 5], b[i + 6]]) as u32;
            let width = u16::from_be_bytes([b[i + 7], b[i + 8]]) as u32;
            return Ok((width, height, b[i + 9]));
        }
        i += 2 + len;
    }
    Err(bad())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_jpeg_sof() {
        // SOI, APP0 (len 4), SOF0: len 11, precision 8, h=0x0010, w=0x0020, 3 comps
        let bytes = [
            0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x00, 0x10,
            0x00, 0x20, 0x03, 0x01, 0x11, 0x00,
        ];
        assert_eq!(jpeg_info(&bytes).unwrap(), (32, 16, 3));
        assert!(jpeg_info(b"not a jpeg").is_err());
    }
}
