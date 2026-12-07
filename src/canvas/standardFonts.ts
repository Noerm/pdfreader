/**
 * Base-14 metrics, WinAnsi encoding and line wrapping.
 * MUST stay identical to src-tauri/engine/src/text.rs so the on-screen preview wraps like the export.
 */

import type { StandardFont } from '../plugins/primitives';

// Helvetica advance widths (1/1000 em) for 0x20..0x7E, from the Adobe AFM.
// prettier-ignore
const HELVETICA_ASCII = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  278, 278, 584, 584, 584, 556, 1015,
  667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
  278, 278, 278, 469, 556, 333,
  556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833,
  556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500,
  334, 260, 334, 584,
] as const;
const HELVETICA_FALLBACK = 556;

// Helvetica-Bold advance widths for 0x20..0x7E (Oblique variants share their upright widths).
// prettier-ignore
const HELVETICA_BOLD_ASCII = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  333, 333, 584, 584, 584, 611, 975,
  722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
  333, 278, 333, 584, 556, 333,
  556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889,
  611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500,
  389, 280, 389, 584,
] as const;

// Times-Roman advance widths for 0x20..0x7E (Adobe AFM, as shipped with pdf.js).
// prettier-ignore
const TIMES_ASCII = [
  250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278,
  500, 500, 500, 500, 500, 500, 500, 500, 500, 500,
  278, 278, 564, 564, 564, 444, 921,
  722, 667, 667, 722, 611, 556, 722, 722, 333, 389, 722, 611, 889,
  722, 722, 556, 722, 667, 556, 611, 722, 722, 944, 722, 722, 611,
  333, 278, 333, 469, 500, 333,
  444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500, 278, 778,
  500, 500, 500, 500, 333, 389, 278, 500, 500, 722, 500, 500, 444,
  480, 200, 480, 541,
] as const;

// Times-Bold advance widths for 0x20..0x7E (Adobe AFM, as shipped with pdf.js).
// prettier-ignore
const TIMES_BOLD_ASCII = [
  250, 333, 555, 500, 500, 1000, 833, 278, 333, 333, 500, 570, 250, 333, 250, 278,
  500, 500, 500, 500, 500, 500, 500, 500, 500, 500,
  333, 333, 570, 570, 570, 500, 930,
  722, 667, 722, 722, 667, 611, 778, 778, 389, 500, 778, 667, 944,
  722, 778, 611, 778, 722, 556, 667, 722, 722, 1000, 722, 722, 667,
  333, 278, 333, 581, 500, 333,
  500, 556, 444, 556, 444, 333, 500, 556, 278, 333, 556, 278, 833,
  556, 500, 556, 556, 444, 389, 333, 556, 500, 722, 500, 500, 444,
  394, 220, 394, 520,
] as const;

// Times-Italic advance widths for 0x20..0x7E (Adobe AFM, as shipped with pdf.js).
// prettier-ignore
const TIMES_ITALIC_ASCII = [
  250, 333, 420, 500, 500, 833, 778, 214, 333, 333, 500, 675, 250, 333, 250, 278,
  500, 500, 500, 500, 500, 500, 500, 500, 500, 500,
  333, 333, 675, 675, 675, 500, 920,
  611, 611, 667, 722, 611, 611, 722, 722, 333, 444, 667, 556, 833,
  667, 722, 611, 722, 611, 500, 556, 722, 611, 833, 611, 556, 556,
  389, 278, 389, 422, 500, 333,
  500, 500, 444, 500, 444, 278, 500, 500, 278, 278, 444, 278, 722,
  500, 500, 500, 500, 389, 389, 278, 500, 444, 667, 444, 444, 389,
  400, 275, 400, 541,
] as const;

// Times-BoldItalic advance widths for 0x20..0x7E (Adobe AFM, as shipped with pdf.js).
// prettier-ignore
const TIMES_BOLD_ITALIC_ASCII = [
  250, 389, 555, 500, 500, 833, 778, 278, 333, 333, 500, 570, 250, 333, 250, 278,
  500, 500, 500, 500, 500, 500, 500, 500, 500, 500,
  333, 333, 570, 570, 570, 500, 832,
  667, 667, 667, 722, 667, 667, 722, 778, 389, 500, 667, 611, 889,
  722, 722, 611, 722, 667, 556, 611, 722, 667, 889, 667, 611, 611,
  333, 278, 333, 570, 500, 333,
  500, 500, 444, 500, 444, 333, 500, 556, 278, 278, 500, 278, 778,
  556, 500, 500, 500, 389, 389, 278, 556, 444, 667, 500, 444, 389,
  348, 220, 348, 570,
] as const;
/** Times widths for Latin-1 letters outside ASCII: most accented lower-case letters are 444–500. */
const TIMES_FALLBACK = 500;

const WINANSI_SPECIALS: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88,
  '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93,
  '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b,
  'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
};

export const FONT_ASCENT: Record<StandardFont, number> = { helvetica: 718, courier: 629, times: 683 };
/** Height of capitals and digits (AFM CapHeight), for centring text in a box. Preview-only. */
export const FONT_CAP_HEIGHT: Record<StandardFont, number> = { helvetica: 718, courier: 562, times: 662 };

/** CSS font stack used for on-screen preview (metric-compatible with the PDF base-14 font). */
export const FONT_CSS: Record<StandardFont, string> = {
  helvetica: 'Helvetica, Arial, "Liberation Sans", sans-serif',
  courier: '"Courier New", Courier, "Liberation Mono", monospace',
  times: '"Times New Roman", Times, "Liberation Serif", serif',
};

export function encodeWinAnsi(ch: string): number | null {
  const code = ch.codePointAt(0)!;
  if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) return code;
  if (code === 0x09) return 0x20;
  return WINANSI_SPECIALS[ch] ?? null;
}

/** Characters the export will replace with '?'. Used to warn while typing. */
export function findUnencodable(text: string): string[] {
  const missing = new Set<string>();
  for (const ch of text) {
    if (ch !== '\n' && ch !== '\r' && encodeWinAnsi(ch) === null) missing.add(ch);
  }
  return [...missing];
}

/** Helvetica's and Courier's slanted styles share the upright widths; Times italic does not. */
function advance(font: StandardFont, byte: number, bold: boolean, italic: boolean): number {
  if (font === 'courier') return 600;
  if (font === 'times') {
    if (byte < 0x20 || byte > 0x7e) return TIMES_FALLBACK;
    const table = bold
      ? italic
        ? TIMES_BOLD_ITALIC_ASCII
        : TIMES_BOLD_ASCII
      : italic
        ? TIMES_ITALIC_ASCII
        : TIMES_ASCII;
    return table[byte - 0x20]!;
  }
  if (byte < 0x20 || byte > 0x7e) return HELVETICA_FALLBACK;
  return (bold ? HELVETICA_BOLD_ASCII : HELVETICA_ASCII)[byte - 0x20]!;
}

/** Glyph advance in points, excluding letter spacing. */
export function charWidth(ch: string, font: StandardFont, fontSize: number, bold = false, italic = false): number {
  return (advance(font, encodeWinAnsi(ch) ?? 0x3f, bold, italic) * fontSize) / 1000;
}

/** `letterSpacing` (points) is added after every character, like the PDF `Tc` operator. */
export function measureText(
  text: string,
  font: StandardFont,
  fontSize: number,
  letterSpacing = 0,
  bold = false,
  italic = false,
): number {
  let units = 0;
  let count = 0;
  for (const ch of text) {
    units += advance(font, encodeWinAnsi(ch) ?? 0x3f, bold, italic);
    count++;
  }
  return (units * fontSize) / 1000 + count * letterSpacing;
}

/** Greedy wrap — same algorithm as Rust `wrap_lines`. */
export function wrapLines(
  text: string,
  font: StandardFont,
  fontSize: number,
  maxWidth: number,
  letterSpacing = 0,
  bold = false,
  italic = false,
): string[] {
  const EPSILON = 1e-6;
  const fits = (s: string) => measureText(s, font, fontSize, letterSpacing, bold, italic) <= maxWidth + EPSILON;
  const lines: string[] = [];

  for (const rawParagraph of text.split('\n')) {
    const paragraph = rawParagraph.replace(/\r+$/, '');
    let line = '';
    for (const word of paragraph.split(' ')) {
      const candidate = line === '' ? word : `${line} ${word}`;
      if (fits(candidate)) {
        line = candidate;
        continue;
      }
      if (line !== '') {
        lines.push(line);
        line = '';
      }
      for (const ch of word) {
        if (!fits(line + ch) && line !== '') {
          lines.push(line);
          line = '';
        }
        line += ch;
      }
    }
    lines.push(line);
  }
  return lines;
}
