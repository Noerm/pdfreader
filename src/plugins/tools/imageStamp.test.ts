import { describe, expect, it } from 'vitest';

import { fitInside, resizeKeepingRatio } from './imageStamp';

describe('fitInside', () => {
  it('fits a wide signature into a tall box, centred, keeping its proportions', () => {
    const r = fitInside(400, 100, { x: 10, y: 20, width: 200, height: 200 });
    expect(r).toEqual({ x: 10, y: 95, width: 200, height: 50 });
  });

  it('fits a tall image into a wide box', () => {
    const r = fitInside(100, 200, { x: 0, y: 0, width: 300, height: 100 });
    expect(r).toEqual({ x: 125, y: 0, width: 50, height: 100 });
  });
});

describe('resizeKeepingRatio', () => {
  const rect = { x: 100, y: 100, width: 200, height: 100 };
  const ratio = (r: { width: number; height: number }) => r.width / r.height;

  it('grows from the bottom-right corner, keeping the top-left corner', () => {
    // Bottom-right in PDF space is "se": right is +x, down is −y.
    const r = resizeKeepingRatio(rect, 'se', 100, 0);
    expect(r.width).toBeCloseTo(300);
    expect(r.height).toBeCloseTo(150);
    expect(r.x).toBe(100);
    expect(r.y + r.height).toBeCloseTo(200); // top edge unchanged
  });

  it('shrinks from the top-left corner, keeping the bottom-right corner', () => {
    const r = resizeKeepingRatio(rect, 'nw', 100, -50);
    expect(r.width).toBeCloseTo(100);
    expect(r.height).toBeCloseTo(50);
    expect(r.x + r.width).toBeCloseTo(300);
    expect(r.y).toBe(100);
  });

  it('never stretches, whichever way the corner is dragged', () => {
    for (const [dx, dy] of [
      [50, 5],
      [-30, 80],
      [10, -60],
    ] as const) {
      expect(ratio(resizeKeepingRatio(rect, 'ne', dx, dy))).toBeCloseTo(2);
    }
  });

  it('stops at a minimum size', () => {
    const r = resizeKeepingRatio(rect, 'se', -500, 500);
    expect(Math.min(r.width, r.height)).toBeCloseTo(8);
    expect(ratio(r)).toBeCloseTo(2);
  });
});
