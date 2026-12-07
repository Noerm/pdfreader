import { describe, expect, it } from 'vitest';

import { createPageTransform } from '../../canvas/coords';
import type { TextBoxAnnotation } from '../../plugins/tools/textBox';
import { alignOffset, PASTE_OFFSET_PT, placedCopy } from './itemActions';

// A4 portrait, and the same page shown rotated 90°.
const crop: [number, number, number, number] = [0, 0, 595, 842];
const upright = createPageTransform({ viewBox: crop, rotation: 0 }, 1);
const rotated = createPageTransform({ viewBox: crop, rotation: 90 }, 1);

const text = (x: number, y: number): TextBoxAnnotation => ({
  id: 'a',
  tool: 'textBox',
  page: 1,
  schemaVersion: 1,
  createdAt: 0,
  x,
  y,
  width: 100,
  text: 'hello',
  font: 'helvetica',
  fontSize: 10,
  lineHeight: 1.2,
  letterSpacing: 0,
  bold: false,
  italic: false,
  color: [0, 0, 0],
});

describe('alignOffset', () => {
  const box = { x: 200, y: 400, width: 100, height: 20 };

  it('moves to the page edges and centre on an upright page', () => {
    expect(alignOffset(box, upright, 'left')).toEqual({ dx: -200, dy: 0 });
    expect(alignOffset(box, upright, 'right').dx).toBeCloseTo(595 - 300);
    expect(alignOffset(box, upright, 'centre').dx).toBeCloseTo((595 - 100) / 2 - 200);
    expect(alignOffset(box, upright, 'top').dy).toBeCloseTo(842 - 420); // PDF y grows upwards
    expect(alignOffset(box, upright, 'bottom').dy).toBeCloseTo(-400);
  });

  it('follows the screen on a rotated page', () => {
    // Rotated 90° clockwise: screen "top" is the page's left edge (x = 0).
    const { dx, dy } = alignOffset(box, rotated, 'top');
    expect(dx).toBeCloseTo(-200);
    expect(dy).toBeCloseTo(0);
  });
});

describe('placedCopy', () => {
  it('makes a new item, moved down and right', () => {
    const original = text(100, 500);
    const copy = placedCopy(original, 1, upright) as TextBoxAnnotation;
    expect(copy.id).not.toBe(original.id);
    expect(copy.x).toBeCloseTo(100 + PASTE_OFFSET_PT);
    expect(copy.y).toBeCloseTo(500 - PASTE_OFFSET_PT);
    expect(copy.text).toBe('hello');
  });

  it('goes the other way at the bottom-right corner of the page', () => {
    const copy = placedCopy(text(495, 12), 1, upright) as TextBoxAnnotation;
    expect(copy.x).toBeCloseTo(495 - PASTE_OFFSET_PT);
    expect(copy.y).toBeCloseTo(12 + PASTE_OFFSET_PT);
  });

  it('moves a copy to another page', () => {
    expect(placedCopy(text(100, 500), 3, upright).page).toBe(3);
  });
});
