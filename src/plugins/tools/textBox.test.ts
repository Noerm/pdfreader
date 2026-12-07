import { describe, expect, it } from 'vitest';

import { charWidth } from '../../canvas/standardFonts';
import { caretAt, type TextBoxAnnotation } from './textBox';

const box = (text: string, width = 500): TextBoxAnnotation => ({
  id: 't',
  tool: 'textBox',
  page: 1,
  schemaVersion: 1,
  createdAt: 0,
  x: 100,
  y: 700,
  width,
  text,
  font: 'courier', // every character is 0.6 em wide, so positions are easy to compute
  fontSize: 10,
  lineHeight: 1.2,
  letterSpacing: 0,
  bold: false,
  italic: false,
  color: [0, 0, 0],
});

const advance = charWidth('a', 'courier', 10); // 6 pt
const lineStep = 12;
/** The point over the gap before column `col` of line `row`. */
const at = (row: number, col: number) => ({ x: 100 + col * advance, y: 700 - row * lineStep - lineStep / 2 });

describe('caretAt', () => {
  it('puts the caret in the gap nearest the click on a single line', () => {
    const a = box('hello world');
    expect(caretAt(a, at(0, 0))).toBe(0);
    expect(caretAt(a, at(0, 4))).toBe(4);
    expect(caretAt(a, { x: 100 + 4.4 * advance, y: 694 })).toBe(4);
    expect(caretAt(a, { x: 100 + 4.6 * advance, y: 694 })).toBe(5);
  });

  it('clamps clicks past the end of a line or the box', () => {
    const a = box('abc\ndef');
    expect(caretAt(a, at(0, 20))).toBe(3);
    expect(caretAt(a, at(5, 1))).toBe(5); // below the last line: last line
    expect(caretAt(a, { x: 0, y: 800 })).toBe(0); // above and left: start
  });

  it('counts the newline between paragraphs', () => {
    const a = box('ab\n\ncd');
    expect(caretAt(a, at(1, 0))).toBe(3); // the empty line
    expect(caretAt(a, at(2, 1))).toBe(5);
  });

  it('skips the space dropped at a word wrap', () => {
    // Width fits "hello" (5 chars) but not "hello world".
    const a = box('hello world', 6 * advance);
    expect(caretAt(a, at(1, 0))).toBe(6); // before "w"
    expect(caretAt(a, at(1, 5))).toBe(11);
  });

  it('follows a long word broken across lines', () => {
    const a = box('abcdefgh', 3 * advance);
    expect(caretAt(a, at(1, 1))).toBe(4);
    expect(caretAt(a, at(2, 2))).toBe(8);
  });
});
