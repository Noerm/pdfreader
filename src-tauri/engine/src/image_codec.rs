//! Decoding (and, for CMYK, re-encoding) of the raster images that Normal/Strong compression
//! may re-encode.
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
    /// Samples per pixel: 1 (DeviceGray), 3 (DeviceRGB) or 4 (DeviceCMYK, JPEG only).
    colors: usize,
    encoding: Encoding,
}

/// A decoded image. CMYK has no `DynamicImage` form, so it is kept as raw samples.
pub(crate) enum Decoded {
    Image(DynamicImage),
    Cmyk(CmykPixels),
}

/// 4 samples per pixel, exactly the values PDF's DCTDecode filter yields for this image (no
/// colour conversion, no inversion), so the page paints the same colours.
pub(crate) struct CmykPixels {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

/// Why an eligible image was not decoded.
#[derive(Debug)]
pub(crate) enum Skip {
    /// The data is broken: worth telling the user.
    Failed,
    /// The data is fine but not what the dictionary claims (e.g. a CMYK JPEG): skip quietly.
    Mismatch,
}

/// `Some` if the stream is an 8-bit DeviceRGB/DeviceGray image, stored raw, as JPEG, or
/// Flate-compressed (optionally with PNG predictors), or an 8-bit DeviceCMYK JPEG, with no
/// `/Decode` array, no `/ImageMask` and no colour-key `/Mask`. Everything else must pass
/// through unchanged.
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
        b"DeviceCMYK" => 4,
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
    // CMYK is only handled as JPEG: that is where the size is (raw CMYK is rare in PDFs).
    if colors == 4 && !matches!(encoding, Encoding::Jpeg) {
        return None;
    }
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

/// Decodes an [`eligible`] image to 8-bit Gray, RGB or raw CMYK pixels.
pub(crate) fn decode(stream: &Stream, info: &Eligible) -> Result<Decoded, Skip> {
    if info.colors == 4 {
        return decode_cmyk_jpeg(&stream.content, info).map(Decoded::Cmyk);
    }
    let row = info.width as usize * info.colors;
    let size = row * info.height as usize;
    let samples = match info.encoding {
        Encoding::Jpeg => return decode_jpeg(&stream.content, info.colors).map(Decoded::Image),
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
    img.map(Decoded::Image).ok_or(Skip::Failed)
}

/// Decodes a 4-component JPEG to raw CMYK samples.
///
/// Only JPEGs *without* an Adobe APP14 marker are taken: with one, the samples are usually
/// stored inverted and viewers disagree on how to read them, so such images are skipped.
/// Without it, every decoder (and PDF's DCTDecode) returns the stored values as they are.
fn decode_cmyk_jpeg(data: &[u8], info: &Eligible) -> Result<CmykPixels, Skip> {
    match jpeg_components(data) {
        Some(4) => {}
        Some(_) => return Err(Skip::Mismatch),
        None => return Err(Skip::Failed),
    }
    if has_app_segment(data, 0xEE) {
        return Err(Skip::Mismatch);
    }
    let options = zune_core::options::DecoderOptions::default()
        .set_strict_mode(false)
        .set_max_width(usize::MAX)
        .set_max_height(usize::MAX)
        .jpeg_set_out_colorspace(zune_core::colorspace::ColorSpace::CMYK);
    let mut decoder = zune_jpeg::JpegDecoder::new_with_options(zune_core::bytestream::ZCursor::new(data), options);
    let pixels = decoder.decode().map_err(|_| Skip::Failed)?;
    let (width, height) = decoder.dimensions().ok_or(Skip::Failed)?;
    let (width, height) = (width as u32, height as u32);
    if (width, height) != (info.width, info.height) {
        return Err(Skip::Mismatch);
    }
    if pixels.len() != width as usize * height as usize * 4 {
        return Err(Skip::Failed);
    }
    Ok(CmykPixels { width, height, data: pixels })
}

/// Encodes raw CMYK samples as a baseline JPEG that decodes to the same values, with no Adobe
/// or JFIF marker, matching what [`decode_cmyk_jpeg`] accepts.
pub(crate) fn encode_cmyk_jpeg(px: &CmykPixels, quality: u8) -> Result<Vec<u8>, Skip> {
    let (Ok(w), Ok(h)) = (u16::try_from(px.width), u16::try_from(px.height)) else {
        return Err(Skip::Mismatch);
    };
    // jpeg-encoder stores CMYK inverted (Adobe convention) and labels it with APP14. Inverting
    // first makes it store the values as given; dropping the APP14 (and JFIF) markers then
    // tells decoders to read them as they are.
    let inverted: Vec<u8> = px.data.iter().map(|v| 255 - v).collect();
    let mut out = Vec::new();
    let mut encoder = jpeg_encoder::Encoder::new(&mut out, quality);
    encoder.set_sampling_factor(jpeg_encoder::SamplingFactor::F_1_1);
    encoder
        .encode(&inverted, w, h, jpeg_encoder::ColorType::Cmyk)
        .map_err(|_| Skip::Failed)?;
    strip_app_segments(&out, &[0xE0, 0xEE]).ok_or(Skip::Failed)
}

/// Area-average downscale of interleaved 8-bit samples (any channel count) to `nw`×`nh`.
/// Each output pixel averages the source pixels its footprint covers, so no channel is
/// treated as alpha and no colour conversion happens.
pub(crate) fn downscale(data: &[u8], w: u32, h: u32, channels: usize, nw: u32, nh: u32) -> Vec<u8> {
    let span = |out: u32, src: u32, dst: u32| {
        let start = (out as u64 * src as u64 / dst as u64) as usize;
        let end = (((out as u64 + 1) * src as u64).div_ceil(dst as u64) as usize).max(start + 1);
        (start, end.min(src as usize))
    };
    let mut out = Vec::with_capacity(nw as usize * nh as usize * channels);
    let mut sums = vec![0u32; channels];
    for oy in 0..nh {
        let (y0, y1) = span(oy, h, nh);
        for ox in 0..nw {
            let (x0, x1) = span(ox, w, nw);
            sums.iter_mut().for_each(|s| *s = 0);
            for y in y0..y1 {
                let row = &data[(y * w as usize + x0) * channels..(y * w as usize + x1) * channels];
                for px in row.chunks_exact(channels) {
                    for (s, &v) in sums.iter_mut().zip(px) {
                        *s += v as u32;
                    }
                }
            }
            let count = ((y1 - y0) * (x1 - x0)) as u32;
            out.extend(sums.iter().map(|s| ((s + count / 2) / count) as u8));
        }
    }
    out
}

/// Whether the JPEG has an `APPn` segment (`marker` = 0xE0..=0xEF) before its first scan.
fn has_app_segment(data: &[u8], marker: u8) -> bool {
    segments(data).is_some_and(|segs| segs.iter().any(|&(m, _, _)| m == marker))
}

/// Copies the JPEG without the listed `APPn` segments.
fn strip_app_segments(data: &[u8], drop: &[u8]) -> Option<Vec<u8>> {
    let segs = segments(data)?;
    let scan_start = segs.last().map(|&(_, _, end)| end)?;
    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(&data[..2]);
    for &(marker, start, end) in &segs {
        if !drop.contains(&marker) {
            out.extend_from_slice(&data[start..end]);
        }
    }
    out.extend_from_slice(&data[scan_start..]);
    Some(out)
}

/// `(marker, start, end)` byte ranges of the header segments after SOI, up to and including
/// the first SOS header. `None` if the header is malformed.
fn segments(data: &[u8]) -> Option<Vec<(u8, usize, usize)>> {
    if !data.starts_with(&[0xFF, 0xD8]) {
        return None;
    }
    let mut segs = Vec::new();
    let mut pos = 2;
    loop {
        if *data.get(pos)? != 0xFF {
            return None;
        }
        let marker = *data.get(pos + 1)?;
        if marker == 0xFF {
            pos += 1; // fill byte
            continue;
        }
        let len = u16::from_be_bytes([*data.get(pos + 2)?, *data.get(pos + 3)?]) as usize;
        let end = pos + 2 + len;
        if end > data.len() || len < 2 {
            return None;
        }
        segs.push((marker, pos, end));
        if marker == 0xDA {
            return Some(segs);
        }
        pos = end;
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn round_trip(color: [u8; 4], w: u32, h: u32) -> Vec<u8> {
        let px = CmykPixels { width: w, height: h, data: color.repeat((w * h) as usize) };
        let jpeg = encode_cmyk_jpeg(&px, 90).unwrap();
        let info = Eligible { width: w, height: h, colors: 4, encoding: Encoding::Jpeg };
        decode_cmyk_jpeg(&jpeg, &info).unwrap().data
    }

    fn mean(px: &[u8]) -> Vec<f64> {
        let n = (px.len() / 4) as f64;
        (0..4).map(|c| px.iter().skip(c).step_by(4).map(|&v| v as f64).sum::<f64>() / n).collect()
    }

    fn varied(w: u32, h: u32) -> Vec<u8> {
        let mut data = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                data.extend([(x % 256) as u8, (y % 256) as u8, ((x + y) % 256) as u8, 30]);
            }
        }
        data
    }

    #[test]
    fn cmyk_round_trip_keeps_values() {
        // Odd size: not a multiple of the 8×8 block.
        assert_eq!(round_trip([100, 150, 200, 50], 101, 67), [100, 150, 200, 50].repeat(101 * 67));

        // Varied content: no subsampling, so every channel keeps its level (subsampled CMYK
        // came back with C, M and Y at about half their values).
        let (w, h) = (640, 480);
        let data = varied(w, h);
        let px = CmykPixels { width: w, height: h, data: data.clone() };
        let jpeg = encode_cmyk_jpeg(&px, 75).unwrap();
        let info = Eligible { width: w, height: h, colors: 4, encoding: Encoding::Jpeg };
        let out = decode_cmyk_jpeg(&jpeg, &info).unwrap().data;
        for (c, (a, b)) in mean(&data).iter().zip(mean(&out)).enumerate() {
            assert!((a - b).abs() < 1.0, "channel {c}: {a} vs {b}");
        }
        let abs_diff = data.iter().zip(&out).map(|(&a, &b)| (a as f64 - b as f64).abs()).sum::<f64>() / data.len() as f64;
        assert!(abs_diff < 4.0, "mean abs diff {abs_diff}");
    }

    #[test]
    fn cmyk_output_has_no_adobe_or_jfif_marker() {
        let px = CmykPixels { width: 16, height: 16, data: vec![10; 16 * 16 * 4] };
        let jpeg = encode_cmyk_jpeg(&px, 75).unwrap();
        let markers: Vec<u8> = segments(&jpeg).unwrap().iter().map(|s| s.0).collect();
        assert!(!markers.contains(&0xEE) && !markers.contains(&0xE0), "{markers:x?}");
        assert_eq!(jpeg_components(&jpeg), Some(4));
    }

    #[test]
    fn adobe_cmyk_jpeg_is_skipped() {
        // jpeg-encoder's own CMYK output carries an Adobe APP14 marker (inverted samples).
        let mut jpeg = Vec::new();
        jpeg_encoder::Encoder::new(&mut jpeg, 75)
            .encode(&[0u8; 8 * 8 * 4], 8, 8, jpeg_encoder::ColorType::Cmyk)
            .unwrap();
        let info = Eligible { width: 8, height: 8, colors: 4, encoding: Encoding::Jpeg };
        assert!(matches!(decode_cmyk_jpeg(&jpeg, &info), Err(Skip::Mismatch)));
    }

    #[test]
    fn downscale_averages_each_channel() {
        let data = varied(640, 480);
        let small = downscale(&data, 640, 480, 4, 320, 240);
        assert_eq!(small.len(), 320 * 240 * 4);
        for (a, b) in mean(&data).iter().zip(mean(&small)) {
            assert!((a - b).abs() < 1.0, "{a} vs {b}");
        }
        // 2×2 blocks of [0, 255 / 255, 0] average to 128 per channel.
        let checker: Vec<u8> = (0..4).flat_map(|i| [if i % 3 == 0 { 0 } else { 255 }; 3]).collect();
        assert_eq!(downscale(&checker, 2, 2, 3, 1, 1), [128, 128, 128]);
    }
}
