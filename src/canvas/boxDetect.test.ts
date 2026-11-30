import { describe, expect, it } from 'vitest';

import { detectBox, type PixelImage } from './boxDetect';

const OPTS = { minLine: 10, maxWidth: 400, maxHeight: 60 };

function blank(width: number, height: number): PixelImage {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
}

function ink(img: PixelImage, x0: number, y0: number, x1: number, y1: number, grey = 0) {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * img.width + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = grey;
    }
  }
}

/** Outline with `t`-px borders; the inside is [x0+t, x1-t) × [y0+t, y1-t). */
function frame(img: PixelImage, x0: number, y0: number, x1: number, y1: number, t = 1, grey = 0) {
  ink(img, x0, y0, x1, y0 + t, grey);
  ink(img, x0, y1 - t, x1, y1, grey);
  ink(img, x0, y0, x0 + t, y1, grey);
  ink(img, x1 - t, y0, x1, y1, grey);
}

describe('detectBox', () => {
  it('finds the inside of a single box', () => {
    const img = blank(300, 100);
    frame(img, 20, 30, 220, 60, 2);
    expect(detectBox(img, 100, 45, OPTS)).toEqual({
      kind: 'box',
      cells: [{ left: 22, top: 32, right: 218, bottom: 58 }],
    });
  });

  it('finds a row of equal character boxes to the right of the click', () => {
    const img = blank(300, 100);
    // 8 cells, 20 px pitch, sharing 1 px borders, light grey ink.
    for (let i = 0; i < 8; i++) frame(img, 10 + i * 20, 20, 31 + i * 20, 45, 1, 150);
    const match = detectBox(img, 60, 32, OPTS);
    expect(match?.kind).toBe('box');
    const cells = match?.kind === 'box' ? match.cells : [];
    expect(cells).toHaveLength(6); // clicked the 3rd of 8
    expect(cells[0]).toEqual({ left: 51, top: 21, right: 70, bottom: 44 });
    expect(cells.map((c) => c.left)).toEqual([51, 71, 91, 111, 131, 151]);
  });

  it('finds faint anti-aliased borders and shaded boxes', () => {
    const img = blank(300, 100);
    ink(img, 0, 0, 300, 100, 235); // light grey fill
    frame(img, 20, 30, 220, 60, 2, 205); // border smeared over 2 px
    expect(detectBox(img, 100, 45, OPTS)).toEqual({
      kind: 'box',
      cells: [{ left: 22, top: 32, right: 218, bottom: 58 }],
    });
  });

  it('stops the row at a gap or a differently sized box', () => {
    const img = blank(300, 100);
    frame(img, 10, 20, 31, 45);
    frame(img, 30, 20, 51, 45);
    frame(img, 50, 20, 111, 45); // much wider
    const match = detectBox(img, 20, 32, OPTS);
    expect(match?.kind === 'box' && match.cells.length).toBe(2);
  });

  it('ignores text inside the box', () => {
    const img = blank(300, 100);
    frame(img, 20, 30, 220, 60);
    ink(img, 60, 38, 62, 46); // a short glyph stem left of the click
    ink(img, 140, 40, 150, 42); // a short glyph bar right of the click
    expect(detectBox(img, 100, 45, OPTS)).toEqual({
      kind: 'box',
      cells: [{ left: 21, top: 31, right: 219, bottom: 59 }],
    });
  });

  it('falls back to side borders for a tall box', () => {
    const img = blank(300, 300);
    frame(img, 20, 10, 220, 290);
    expect(detectBox(img, 100, 150, OPTS)).toEqual({ kind: 'columns', left: 21, right: 219 });
  });

  it('returns null on open page or on a line', () => {
    const img = blank(300, 100);
    expect(detectBox(img, 100, 50, OPTS)).toBeNull();
    ink(img, 0, 50, 300, 51); // an underline only
    expect(detectBox(img, 100, 45, OPTS)).toBeNull();
    expect(detectBox(img, 100, 50, OPTS)).toBeNull();
  });
});
