//! Decoding of the raster images that Normal/Strong merge compression may re-encode.
//!
//! (`image.rs` is the other direction: stamping PNG/JPEG files into a PDF.)

use std::io::Read;

use ::image::{DynamicImage, GrayImage, ImageFormat, RgbImage};
use lopdf::{Dictionary, Object, Stream};

/// Larger images pass through untouched rather than risk huge allocations.
const MAX_PIXELS: u64 = 64 * 1024 * 1024;

/// How an eligible image's samples are stored.
enum Encoding {
    Raw,
    Flate { png_predictor: bool },
    Jpeg,
}

/// An image stream this module knows how to decode.
pub(crate) struct Eligible {
    width: u32,
    height: u32,
    /// Samples per pixel: 1 (DeviceGray) or 3 (DeviceRGB).
    colors: usize,
    encoding: Encoding,
}

/// Why an eligible image was not decoded.
pub(crate) enum Skip {
    /// The data is broken: worth telling the user.
    Failed,
    /// The data is fine but not what the dictionary claims (e.g. a CMYK JPEG): skip quietly.
    Mismatch,
}

/// `Some` if the stream is an 8-bit DeviceRGB/DeviceGray image, stored raw, as JPEG, or
/// Flate-compressed (optionally with PNG predictors), with no `/Decode` array, no
/// `/ImageMask` and no colour-key `/Mask`. Everything else must pass through unchanged.
pub(crate) fn eligible(stream: &Stream) -> Option<Eligible> {
    let d = &stream.dict;
    if name(d, b"Subtype") != Some(b"Image") || d.has(b"Decode") {
        return None;
    }
    if matches!(d.get(b"ImageMask"), Ok(Object::Boolean(true))) {
        return None;
    }
    // A colour-key mask names exact sample values, which lossy coding would not preserve.
    if matches!(d.get(b"Mask"), Ok(Object::Array(_))) {
        return None;
    }
    if !matches!(d.get(b"BitsPerComponent"), Ok(Object::Integer(8))) {
        return None;
    }
    let colors = match name(d, b"ColorSpace")? {
        b"DeviceRGB" => 3,
        b"DeviceGray" => 1,
        _ => return None,
    };
    let width = positive(d.get(b"Width").ok()?)?;
    let height = positive(d.get(b"Height").ok()?)?;
    if width as u64 * height as u64 > MAX_PIXELS {
        return None;
    }

    let filter = match d.get(b"Filter") {
        Err(_) | Ok(Object::Null) => None,
        Ok(Object::Name(n)) => Some(n.as_slice()),
        Ok(Object::Array(a)) if a.is_empty() => None,
        Ok(Object::Array(a)) if a.len() == 1 => Some(a[0].as_name().ok()?),
        Ok(_) => return None,
    };
    let parms = match d.get(b"DecodeParms") {
        Err(_) | Ok(Object::Null) => None,
        Ok(Object::Dictionary(p)) => Some(p),
        Ok(Object::Array(a)) if a.len() == 1 => match &a[0] {
            Object::Null => None,
            Object::Dictionary(p) => Some(p),
            _ => return None,
        },
        Ok(_) => return None,
    };
    let encoding = match filter {
        None => Encoding::Raw,
        Some(b"DCTDecode") if parms.is_none() => Encoding::Jpeg,
        Some(b"FlateDecode") => Encoding::Flate { png_predictor: png_predictor(parms, width, colors)? },
        _ => return None,
    };
    Some(Eligible { width, height, colors, encoding })
}

/// `Some(false)` for no predictor, `Some(true)` for PNG predictors laid out like the image
/// itself, `None` for anything else (TIFF predictor, unusual `/Colors` or `/Columns`).
fn png_predictor(parms: Option<&Dictionary>, width: u32, colors: usize) -> Option<bool> {
    let Some(p) = parms else { return Some(false) };
    let int = |key: &[u8], default: i64| match p.get(key) {
        Err(_) => Some(default),
        Ok(Object::Integer(v)) => Some(*v),
        Ok(_) => None,
    };
    match int(b"Predictor", 1)? {
        1 => Some(false),
        10..=15 => {
            let laid_out = int(b"Colors", colors as i64)? == colors as i64
                && int(b"BitsPerComponent", 8)? == 8
                && int(b"Columns", width as i64)? == width as i64;
            laid_out.then_some(true)
        }
        _ => None,
    }
}

/// Decodes an [`eligible`] image to 8-bit Gray or RGB pixels.
pub(crate) fn decode(stream: &Stream, info: &Eligible) -> Result<DynamicImage, Skip> {
    let row = info.width as usize * info.colors;
    let size = row * info.height as usize;
    let samples = match info.encoding {
        Encoding::Jpeg => return decode_jpeg(&stream.content, info.colors),
        Encoding::Raw => stream.content.get(..size).ok_or(Skip::Failed)?.to_vec(),
        Encoding::Flate { png_predictor: false } => inflate(&stream.content, size)?,
        Encoding::Flate { png_predictor: true } => {
            let filtered = inflate(&stream.content, (row + 1) * info.height as usize)?;
            png_unfilter(&filtered, row, info.colors)?
        }
    };
    let (w, h) = (info.width, info.height);
    let img = match info.colors {
        1 => GrayImage::from_raw(w, h, samples).map(DynamicImage::ImageLuma8),
        _ => RgbImage::from_raw(w, h, samples).map(DynamicImage::ImageRgb8),
    };
    img.ok_or(Skip::Failed)
}

/// Exactly `len` bytes of zlib-inflated data; trailing data is ignored.
fn inflate(data: &[u8], len: usize) -> Result<Vec<u8>, Skip> {
    let mut out = Vec::with_capacity(len);
    flate2::read::ZlibDecoder::new(data)
        .take(len as u64)
        .read_to_end(&mut out)
        .map_err(|_| Skip::Failed)?;
    if out.len() < len {
        return Err(Skip::Failed);
    }
    Ok(out)
}

/// Reverses PNG row filters (each row is a filter-type byte followed by `row` bytes).
fn png_unfilter(data: &[u8], row: usize, bpp: usize) -> Result<Vec<u8>, Skip> {
    let mut out: Vec<u8> = Vec::with_capacity(data.len() / (row + 1) * row);
    for (r, line) in data.chunks_exact(row + 1).enumerate() {
        let (kind, line) = (line[0], &line[1..]);
        let start = out.len();
        for i in 0..row {
            let a = if i >= bpp { out[start + i - bpp] } else { 0 };
            let b = if r > 0 { out[start + i - row] } else { 0 };
            let c = if r > 0 && i >= bpp { out[start + i - row - bpp] } else { 0 };
            let pred = match kind {
                0 => 0,
                1 => a,
                2 => b,
                3 => ((a as u16 + b as u16) / 2) as u8,
                4 => paeth(a, b, c),
                _ => return Err(Skip::Failed),
            };
            out.push(line[i].wrapping_add(pred));
        }
    }
    Ok(out)
}

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let p = a as i16 + b as i16 - c as i16;
    let (pa, pb, pc) = ((p - a as i16).abs(), (p - b as i16).abs(), (p - c as i16).abs());
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

/// Decodes a JPEG whose component count must match the dictionary's colour space; a
/// CMYK (Adobe) JPEG labelled DeviceRGB, say, is a mismatch rather than a failure.
fn decode_jpeg(data: &[u8], colors: usize) -> Result<DynamicImage, Skip> {
    match jpeg_components(data) {
        Some(n) if n as usize != colors => return Err(Skip::Mismatch),
        Some(_) => {}
        None => return Err(Skip::Failed),
    }
    let img = ::image::load_from_memory_with_format(data, ImageFormat::Jpeg).map_err(|_| Skip::Failed)?;
    match (&img, colors) {
        (DynamicImage::ImageLuma8(_), 1) | (DynamicImage::ImageRgb8(_), 3) => Ok(img),
        _ => Err(Skip::Mismatch),
    }
}

/// The component count from a JPEG's start-of-frame header.
fn jpeg_components(data: &[u8]) -> Option<u8> {
    if !data.starts_with(&[0xFF, 0xD8]) {
        return None;
    }
    let mut pos = 2;
    loop {
        // Markers may be preceded by fill bytes.
        while *data.get(pos)? == 0xFF && *data.get(pos + 1)? == 0xFF {
            pos += 1;
        }
        if *data.get(pos)? != 0xFF {
            return None;
        }
        let marker = *data.get(pos + 1)?;
        pos += 2;
        if matches!(marker, 0x01 | 0xD0..=0xD7) {
            continue; // no payload
        }
        if matches!(marker, 0xD9 | 0xDA) {
            return None; // end of image / scan data before any frame header
        }
        let len = u16::from_be_bytes([*data.get(pos)?, *data.get(pos + 1)?]) as usize;
        if matches!(marker, 0xC0..=0xCF) && !matches!(marker, 0xC4 | 0xC8 | 0xCC) {
            // length(2) precision(1) height(2) width(2) components(1)
            return data.get(pos + 7).copied();
        }
        pos += len;
    }
}

fn name<'a>(d: &'a Dictionary, key: &[u8]) -> Option<&'a [u8]> {
    match d.get(key) {
        Ok(Object::Name(n)) => Some(n),
        _ => None,
    }
}

fn positive(o: &Object) -> Option<u32> {
    match o {
        Object::Integer(v) if *v > 0 && *v <= u32::MAX as i64 => Some(*v as u32),
        _ => None,
    }
}
