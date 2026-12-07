import { describe, expect, it } from 'vitest';

import { encodeWinAnsi, findUnencodable, measureText, wrapLines } from './standardFonts';

// These cases are duplicated in src-tauri/engine/src/text.rs — both sides must agree.
describe('standard fonts (parity with Rust text.rs)', () => {
  it('measures with AFM widths', () => {
    expect(measureText('Hello', 'helvetica', 10)).toBeCloseTo(22.78, 9);
    expect(measureText('Hello', 'courier', 10)).toBeCloseTo(30, 9);
    // 5 chars x 2pt letter spacing
    expect(measureText('Hello', 'courier', 10, 2)).toBeCloseTo(40, 9);
    // Bold: 722 + 556 + 278 + 278 + 611 = 2445 units; Courier is the same in every style.
    expect(measureText('Hello', 'helvetica', 10, 0, true)).toBeCloseTo(24.45, 9);
    expect(measureText('Hello', 'courier', 10, 0, true)).toBeCloseTo(30, 9);
  });

  it('wraps words and breaks long words', () => {
    expect(wrapLines('aaa bbb ccc', 'courier', 10, 50)).toEqual(['aaa bbb', 'ccc']);
    expect(wrapLines('abcdefgh', 'courier', 10, 18)).toEqual(['abc', 'def', 'gh']);
    expect(wrapLines('one\n\ntwo', 'courier', 10, 100)).toEqual(['one', '', 'two']);
    // 8pt per char with 2pt spacing: 3 chars fit in 24pt
    expect(wrapLines('abcdefgh', 'courier', 10, 24, 2)).toEqual(['abc', 'def', 'gh']);
  });

  it('encodes WinAnsi and flags the rest', () => {
    expect([...'Café –'].map(encodeWinAnsi)).toEqual([0x43, 0x61, 0x66, 0xe9, 0x20, 0x96]);
    expect(findUnencodable('Selamat datang 中文 😀')).toEqual(['中', '文', '😀']);
  });

  it('measures Times like the Rust engine, in every style', () => {
    // Same values as text.rs `measures_times_in_every_style`.
    expect(measureText('Hello', 'times', 10)).toBeCloseTo(22.22, 9);
    expect(measureText('Hello', 'times', 10, 0, true)).toBeCloseTo(22.78, 9);
    expect(measureText('Ready', 'times', 10)).toBeCloseTo(25.55, 9);
    expect(measureText('Ready', 'times', 10, 0, false, true)).toBeCloseTo(24.99, 9);
  });
});
