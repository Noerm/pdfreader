//! Base-14 font metrics, WinAnsi encoding and line wrapping.
//!
//! MUST stay identical to `src/canvas/standardFonts.ts` so on-screen wrapping matches the export.

use crate::primitives::StandardFont;

/// Helvetica advance widths (1/1000 em) for WinAnsi 0x20..=0x7E, from the Adobe AFM.
const HELVETICA_ASCII: [u16; 95] = [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, // 0x20-0x2F
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, // 0-9
    278, 278, 584, 584, 584, 556, 1015, // :;<=>?@
    667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, // A-M
    722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, // N-Z
    278, 278, 278, 469, 556, 333, // [\]^_`
    556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, // a-m
    556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, // n-z
    334, 260, 334, 584, // {|}~
];
const HELVETICA_FALLBACK: u16 = 556;

/// Helvetica-Bold advance widths for 0x20..=0x7E (Oblique variants share their upright widths).
const HELVETICA_BOLD_ASCII: [u16; 95] = [
    278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, // 0x20-0x2F
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, // 0-9
    333, 333, 584, 584, 584, 611, 975, // :;<=>?@
    722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, // A-M
    722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, // N-Z
    333, 278, 333, 584, 556, 333, // [\]^_`
    556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, // a-m
    611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, // n-z
    389, 280, 389, 584, // {|}~
];

impl StandardFont {
    pub fn base_font(self, bold: bool, italic: bool) -> &'static str {
        match (self, bold, italic) {
            (StandardFont::Helvetica, false, false) => "Helvetica",
            (StandardFont::Helvetica, true, false) => "Helvetica-Bold",
            (StandardFont::Helvetica, false, true) => "Helvetica-Oblique",
            (StandardFont::Helvetica, true, true) => "Helvetica-BoldOblique",
            (StandardFont::Courier, false, false) => "Courier",
            (StandardFont::Courier, true, false) => "Courier-Bold",
            (StandardFont::Courier, false, true) => "Courier-Oblique",
            (StandardFont::Courier, true, true) => "Courier-BoldOblique",
        }
    }

    /// Ascender in 1/1000 em, used to place the first baseline below the box top.
    pub fn ascent(self) -> f64 {
        match self {
            StandardFont::Helvetica => 718.0,
            StandardFont::Courier => 629.0,
        }
    }

    pub fn advance(self, byte: u8, bold: bool) -> u16 {
        match self {
            StandardFont::Courier => 600,
            StandardFont::Helvetica => match byte {
                0x20..=0x7E if bold => HELVETICA_BOLD_ASCII[(byte - 0x20) as usize],
                0x20..=0x7E => HELVETICA_ASCII[(byte - 0x20) as usize],
                _ => HELVETICA_FALLBACK,
            },
        }
    }

    /// `letter_spacing` (points) is added after every character, like the PDF `Tc` operator.
    pub fn measure(self, text: &str, font_size: f64, letter_spacing: f64, bold: bool) -> f64 {
        let (units, count) = text.chars().fold((0u32, 0u32), |(units, count), c| {
            (units + self.advance(encode_winansi(c).unwrap_or(b'?'), bold) as u32, count + 1)
        });
        units as f64 * font_size / 1000.0 + count as f64 * letter_spacing
    }
}

/// Maps a char to its WinAnsiEncoding byte, if representable.
pub fn encode_winansi(c: char) -> Option<u8> {
    let code = c as u32;
    match code {
        0x20..=0x7E | 0xA0..=0xFF => Some(code as u8),
        0x09 => Some(b' '),
        _ => Some(match c {
            '€' => 0x80,
            '‚' => 0x82,
            'ƒ' => 0x83,
            '„' => 0x84,
            '…' => 0x85,
            '†' => 0x86,
            '‡' => 0x87,
            'ˆ' => 0x88,
            '‰' => 0x89,
            'Š' => 0x8A,
            '‹' => 0x8B,
            'Œ' => 0x8C,
            'Ž' => 0x8E,
            '‘' => 0x91,
            '’' => 0x92,
            '“' => 0x93,
            '”' => 0x94,
            '•' => 0x95,
            '–' => 0x96,
            '—' => 0x97,
            '˜' => 0x98,
            '™' => 0x99,
            'š' => 0x9A,
            '›' => 0x9B,
            'œ' => 0x9C,
            'ž' => 0x9E,
            'Ÿ' => 0x9F,
            _ => return None,
        }),
    }
}

/// Encodes a line, replacing unrepresentable chars with `?`. Returns (bytes, replaced chars).
pub fn encode_line(line: &str) -> (Vec<u8>, Vec<char>) {
    let mut replaced = Vec::new();
    let bytes = line
        .chars()
        .map(|c| {
            encode_winansi(c).unwrap_or_else(|| {
                replaced.push(c);
                b'?'
            })
        })
        .collect();
    (bytes, replaced)
}

/// Greedy word wrap. Paragraphs split on `\n`; words split on single spaces; words wider than
/// `max_width` are broken per character.
pub fn wrap_lines(
    text: &str,
    font: StandardFont,
    font_size: f64,
    max_width: f64,
    letter_spacing: f64,
    bold: bool,
) -> Vec<String> {
    const EPSILON: f64 = 1e-6;
    let fits = |s: &str| font.measure(s, font_size, letter_spacing, bold) <= max_width + EPSILON;
    let mut lines = Vec::new();

    for paragraph in text.split('\n') {
        let paragraph = paragraph.trim_end_matches('\r');
        let mut line = String::new();
        for word in paragraph.split(' ') {
            let candidate = if line.is_empty() {
                word.to_string()
            } else {
                format!("{line} {word}")
            };
            if fits(&candidate) {
                line = candidate;
                continue;
            }
            if !line.is_empty() {
                lines.push(std::mem::take(&mut line));
            }
            for ch in word.chars() {
                let mut next = line.clone();
                next.push(ch);
                if !fits(&next) && !line.is_empty() {
                    lines.push(std::mem::take(&mut line));
                }
                line.push(ch);
            }
        }
        lines.push(line);
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn measures_helvetica() {
        // "Hello" = 722 + 556 + 222 + 222 + 556 = 2278 units
        assert!((StandardFont::Helvetica.measure("Hello", 10.0, 0.0, false) - 22.78).abs() < 1e-9);
        assert!((StandardFont::Courier.measure("Hello", 10.0, 0.0, false) - 30.0).abs() < 1e-9);
        // 5 chars x 2pt letter spacing
        assert!((StandardFont::Courier.measure("Hello", 10.0, 2.0, false) - 40.0).abs() < 1e-9);
        // Bold: 722 + 556 + 278 + 278 + 611 = 2445 units; Courier is the same in every style.
        assert!((StandardFont::Helvetica.measure("Hello", 10.0, 0.0, true) - 24.45).abs() < 1e-9);
        assert!((StandardFont::Courier.measure("Hello", 10.0, 0.0, true) - 30.0).abs() < 1e-9);
    }

    #[test]
    fn wraps_words_and_breaks_long_words() {
        let lines = wrap_lines("aaa bbb ccc", StandardFont::Courier, 10.0, 50.0, 0.0, false);
        assert_eq!(lines, vec!["aaa bbb", "ccc"]);
        let lines = wrap_lines("abcdefgh", StandardFont::Courier, 10.0, 18.0, 0.0, false);
        assert_eq!(lines, vec!["abc", "def", "gh"]);
        let lines = wrap_lines("one\n\ntwo", StandardFont::Courier, 10.0, 100.0, 0.0, false);
        assert_eq!(lines, vec!["one", "", "two"]);
        // 8pt per char with 2pt spacing: 3 chars fit in 24pt
        let lines = wrap_lines("abcdefgh", StandardFont::Courier, 10.0, 24.0, 2.0, false);
        assert_eq!(lines, vec!["abc", "def", "gh"]);
    }

    #[test]
    fn encodes_latin_and_flags_others() {
        let (bytes, replaced) = encode_line("Café – 中");
        assert_eq!(bytes, vec![b'C', b'a', b'f', 0xE9, b' ', 0x96, b' ', b'?']);
        assert_eq!(replaced, vec!['中']);
    }
}
