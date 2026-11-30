import { describe, expect, it } from 'vitest';

import {
  backingStoreSize,
  canvasTransformForPdf,
  createPageTransform,
  cssToPdfPoint,
  pdfRectToCss,
  pdfToCssPoint,
} from './coords';

const letter = { viewBox: [0, 0, 612, 792] as const, rotation: 0 };

describe('createPageTransform', () => {
  it('matches pdf.js for an unrotated page', () => {
    const t = createPageTransform(letter, 1);
    expect(t.pdfToCss).toEqual([1, 0, 0, -1, 0, 792]);
    expect([t.cssWidth, t.cssHeight]).toEqual([612, 792]);
    expect(pdfToCssPoint(t, { x: 0, y: 0 })).toEqual({ x: 0, y: 792 });
  });

  it('matches pdf.js for 90° rotation', () => {
    const t = createPageTransform({ ...letter, rotation: 90 }, 1);
    expect(t.pdfToCss).toEqual([0, 1, 1, 0, 0, 0]);
    expect([t.cssWidth, t.cssHeight]).toEqual([792, 612]);
  });

  it('handles offset crop boxes', () => {
    const t = createPageTransform({ viewBox: [50, 100, 662, 892], rotation: 0 }, 2);
    expect(pdfToCssPoint(t, { x: 50, y: 892 })).toEqual({ x: 0, y: 0 });
    expect(pdfToCssPoint(t, { x: 662, y: 100 })).toEqual({ x: 1224, y: 1584 });
  });

  it.each([0, 90, 180, 270, -90])('round-trips points at rotation %i', (rotation) => {
    const t = createPageTransform({ viewBox: [10, 20, 600, 800], rotation }, 1.75);
    const p = { x: 123.4, y: 567.8 };
    const css = pdfToCssPoint(t, p);
    const back = cssToPdfPoint(t, css.x, css.y);
    expect(back.x).toBeCloseTo(p.x, 9);
    expect(back.y).toBeCloseTo(p.y, 9);
  });

  it('keeps annotations stable across zoom levels', () => {
    const rect = { x: 72, y: 690, width: 120, height: 30 };
    const at1 = pdfRectToCss(createPageTransform(letter, 1), rect);
    const at3 = pdfRectToCss(createPageTransform(letter, 3), rect);
    expect(at3.left).toBeCloseTo(at1.left * 3);
    expect(at3.top).toBeCloseTo(at1.top * 3);
    expect(at3.width).toBeCloseTo(at1.width * 3);
  });

  it('rejects non-right-angle rotation', () => {
    expect(() => createPageTransform({ ...letter, rotation: 45 }, 1)).toThrow();
  });
});

describe('backing store', () => {
  it('multiplies by DPR', () => {
    expect(backingStoreSize(612, 792, 2)).toEqual({ width: 1224, height: 1584, effectiveDpr: 2 });
  });

  it('caps pixel count by lowering DPR', () => {
    const bs = backingStoreSize(4000, 4000, 2, 16_000_000);
    expect(bs.width * bs.height).toBeLessThanOrEqual(16_000_000);
    expect(bs.effectiveDpr).toBeCloseTo(1);
  });

  it('builds a PDF-space canvas matrix', () => {
    const t = createPageTransform(letter, 1);
    expect(canvasTransformForPdf(t, 2)).toEqual([2, 0, 0, -2, 0, 1584]);
  });
});
