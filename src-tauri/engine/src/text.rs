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

/// Times-Roman advance widths for 0x20..=0x7E (Adobe AFM, as shipped with pdf.js).
const TIMES_ASCII: [u16; 95] = [
    250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278,
    500, 500, 500, 500, 500, 500, 500, 500, 500, 500,
    278, 278, 564, 564, 564, 444, 921,
    722, 667, 667, 722, 611, 556, 722, 722, 333, 389, 722, 611, 889,
    722, 722, 556, 722, 667, 556, 611, 722, 722, 944, 722, 722, 611,
    333, 278, 333, 469, 500, 333,
    444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500, 278, 778,
    500, 500, 500, 500, 333, 389, 278, 500, 500, 722, 500, 500, 444,
    480, 200, 480, 541,
];

/// Times-Bold advance widths for 0x20..=0x7E (Adobe AFM, as shipped with pdf.js).
const TIMES_BOLD_ASCII: [u16; 95] = [
    250, 333, 555, 500, 500, 1000, 833, 278, 333, 333, 500, 570, 250, 333, 250, 278,
    500, 500, 500, 500, 500, 500, 500, 500, 500, 500,
    333, 333, 570, 570, 570, 500, 930,
    722, 667, 722, 722, 667, 611, 778, 778, 389, 500, 778, 667, 944,
    722, 778, 611, 778, 722, 556, 667, 722, 722, 1000, 722, 722, 667,
    333, 278, 333, 581, 500, 333,
    500, 556, 444, 556, 444, 333, 500, 556, 278, 333, 556, 278, 833,
    556, 500, 556, 556, 444, 389, 333, 556, 500, 722, 500, 500, 444,
    394, 220, 394, 520,
];

/// Times-Italic advance widths for 0x20..=0x7E (Adobe AFM, as shipped with pdf.js).
const TIMES_ITALIC_ASCII: [u16; 95] = [
    250, 333, 420, 500, 500, 833, 778, 214, 333, 333, 500, 675, 250, 333, 250, 278,
    500, 500, 500, 500, 500, 500, 500, 500, 500, 500,
    333, 333, 675, 675, 675, 500, 920,
    611, 611, 667, 722, 611, 611, 722, 722, 333, 444, 667, 556, 833,
    667, 722, 611, 722, 611, 500, 556, 722, 611, 833, 611, 556, 556,
    389, 278, 389, 422, 500, 333,
    500, 500, 444, 500, 444, 278, 500, 500, 278, 278, 444, 278, 722,
    500, 500, 500, 500, 389, 389, 278, 500, 444, 667, 444, 444, 389,
    400, 275, 400, 541,
];

/// Times-BoldItalic advance widths for 0x20..=0x7E (Adobe AFM, as shipped with pdf.js).
const TIMES_BOLD_ITALIC_ASCII: [u16; 95] = [
    250, 389, 555, 500, 500, 833, 778, 278, 333, 333, 500, 570, 250, 333, 250, 278,
    500, 500, 500, 500, 500, 500, 500, 500, 500, 500,
    333, 333, 570, 570, 570, 500, 832,
    667, 667, 667, 722, 667, 667, 722, 778, 389, 500, 667, 611, 889,
    722, 722, 611, 722, 667, 556, 611, 722, 667, 889, 667, 611, 611,
    333, 278, 333, 570, 500, 333,
    500, 500, 444, 500, 444, 333, 500, 556, 278, 278, 500, 278, 778,
    556, 500, 500, 500, 389, 389, 278, 556, 444, 667, 500, 444, 389,
    348, 220, 348, 570,
];
/// Times widths for Latin-1 letters outside ASCII: most accented lower-case letters are 444–500.
const TIMES_FALLBACK: u16 = 500;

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
            (StandardFont::Times, false, false) => "Times-Roman",
            (StandardFont::Times, true, false) => "Times-Bold",
            (StandardFont::Times, false, true) => "Times-Italic",
            (StandardFont::Times, true, true) => "Times-BoldItalic",
        }
    }

    /// Ascender in 1/1000 em, used to place the first baseline below the box top.
    pub fn ascent(self) -> f64 {
        match self {
            StandardFont::Helvetica => 718.0,
            StandardFont::Courier => 629.0,
            StandardFont::Times => 683.0,
        }
    }

    /// Helvetica's and Courier's slanted styles share the upright widths; Times italic does not.
    pub fn advance(self, byte: u8, bold: bool, italic: bool) -> u16 {
        match self {
            StandardFont::Courier => 600,
            StandardFont::Times => match (byte, bold, italic) {
                (0x20..=0x7E, false, false) => TIMES_ASCII[(byte - 0x20) as usize],
                (0x20..=0x7E, true, false) => TIMES_BOLD_ASCII[(byte - 0x20) as usize],
                (0x20..=0x7E, false, true) => TIMES_ITALIC_ASCII[(byte - 0x20) as usize],
                (0x20..=0x7E, true, true) => TIMES_BOLD_ITALIC_ASCII[(byte - 0x20) as usize],
                _ => TIMES_FALLBACK,
            },
            StandardFont::Helvetica => match byte {
                0x20..=0x7E if bold => HELVETICA_BOLD_ASCII[(byte - 0x20) as usize],
                0x20..=0x7E => HELVETICA_ASCII[(byte - 0x20) as usize],
                _ => HELVETICA_FALLBACK,
            },
        }
    }

    /// `letter_spacing` (points) is added after every character, like the PDF `Tc` operator.
    pub fn measure(self, text: &str, font_size: f64, letter_spacing: f64, bold: bool, italic: bool) -> f64 {
        let (units, count) = text.chars().fold((0u32, 0u32), |(units, count), c| {
            (units + self.advance(encode_winansi(c).unwrap_or(b'?'), bold, italic) as u32, count + 1)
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
    italic: bool,
) -> Vec<String> {
    const EPSILON: f64 = 1e-6;
    let fits = |s: &str| font.measure(s, font_size, letter_spacing, bold, italic) <= max_width + EPSILON;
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
        assert!((StandardFont::Helvetica.measure("Hello", 10.0, 0.0, false, false) - 22.78).abs() < 1e-9);
        assert!((StandardFont::Courier.measure("Hello", 10.0, 0.0, false, false) - 30.0).abs() < 1e-9);
        // 5 chars x 2pt letter spacing
        assert!((StandardFont::Courier.measure("Hello", 10.0, 2.0, false, false) - 40.0).abs() < 1e-9);
        // Bold: 722 + 556 + 278 + 278 + 611 = 2445 units; Courier is the same in every style.
        assert!((StandardFont::Helvetica.measure("Hello", 10.0, 0.0, true, false) - 24.45).abs() < 1e-9);
        assert!((StandardFont::Courier.measure("Hello", 10.0, 0.0, true, false) - 30.0).abs() < 1e-9);
    }

    #[test]
    fn measures_times_in_every_style() {
        let times = |text: &str, bold, italic| StandardFont::Times.measure(text, 10.0, 0.0, bold, italic);
        // Hello: H 722 + e 444 + l 278 + l 278 + o 500 = 2222; bold H is 778 (2278).
        assert!((times("Hello", false, false) - 22.22).abs() < 1e-9);
        assert!((times("Hello", true, false) - 22.78).abs() < 1e-9);
        // Ready: roman R 667 e 444 a 444 d 500 y 500 = 2555; italic R 611 a 500 y 444 = 2499.
        assert!((times("Ready", false, false) - 25.55).abs() < 1e-9);
        assert!((times("Ready", false, true) - 24.99).abs() < 1e-9);
        assert_eq!(StandardFont::Times.base_font(true, true), "Times-BoldItalic");
        assert_eq!(StandardFont::Times.base_font(false, false), "Times-Roman");
    }

    #[test]
    fn wraps_words_and_breaks_long_words() {
        let lines = wrap_lines("aaa bbb ccc", StandardFont::Courier, 10.0, 50.0, 0.0, false, false);
        assert_eq!(lines, vec!["aaa bbb", "ccc"]);
        let lines = wrap_lines("abcdefgh", StandardFont::Courier, 10.0, 18.0, 0.0, false, false);
        assert_eq!(lines, vec!["abc", "def", "gh"]);
        let lines = wrap_lines("one\n\ntwo", StandardFont::Courier, 10.0, 100.0, 0.0, false, false);
        assert_eq!(lines, vec!["one", "", "two"]);
        // 8pt per char with 2pt spacing: 3 chars fit in 24pt
        let lines = wrap_lines("abcdefgh", StandardFont::Courier, 10.0, 24.0, 2.0, false, false);
        assert_eq!(lines, vec!["abc", "def", "gh"]);
    }

    #[test]
    fn encodes_latin_and_flags_others() {
        let (bytes, replaced) = encode_line("Café – 中");
        assert_eq!(bytes, vec![b'C', b'a', b'f', 0xE9, b' ', 0x96, b' ', b'?']);
        assert_eq!(replaced, vec!['中']);
    }
}
