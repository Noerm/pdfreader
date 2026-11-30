//! Content-stream text builder with deterministic number formatting.

use std::io::Write;

use flate2::{write::ZlibEncoder, Compression};

#[derive(Default)]
pub struct ContentBuilder {
    buf: String,
}

impl ContentBuilder {
    pub fn new() -> Self {
        Self::default()
    }

    /// Appends one operator line, e.g. `op(&[x, y], "m")`.
    pub fn op(&mut self, operands: &[f64], operator: &str) -> &mut Self {
        for v in operands {
            self.buf.push_str(&fmt_num(*v));
            self.buf.push(' ');
        }
        self.buf.push_str(operator);
        self.buf.push('\n');
        self
    }

    /// Appends a raw line (names, hex strings) verbatim.
    pub fn raw(&mut self, line: &str) -> &mut Self {
        self.buf.push_str(line);
        self.buf.push('\n');
        self
    }

    pub fn is_empty(&self) -> bool {
        self.buf.is_empty()
    }

    pub fn into_bytes(self) -> Vec<u8> {
        self.buf.into_bytes()
    }
}

/// Up to 4 decimals, no exponent, no trailing zeros, never `-0`.
pub fn fmt_num(v: f64) -> String {
    let v = if v.abs() < 1e-9 { 0.0 } else { v };
    let s = format!("{v:.4}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" { "0".to_string() } else { s.to_string() }
}

pub fn hex_string(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2 + 2);
    s.push('<');
    for b in bytes {
        s.push_str(&format!("{b:02X}"));
    }
    s.push('>');
    s
}

/// zlib-compresses data for `/Filter /FlateDecode`.
pub fn deflate(data: &[u8]) -> Vec<u8> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(data).expect("writing to Vec cannot fail");
    encoder.finish().expect("writing to Vec cannot fail")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_numbers_compactly() {
        assert_eq!(fmt_num(100.0), "100");
        assert_eq!(fmt_num(0.35), "0.35");
        assert_eq!(fmt_num(-0.00001), "0");
        assert_eq!(fmt_num(12.123456), "12.1235");
        assert_eq!(fmt_num(-3.5), "-3.5");
    }

    #[test]
    fn hex_encodes() {
        assert_eq!(hex_string(b"Hi"), "<4869>");
    }
}
