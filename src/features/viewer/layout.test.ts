import { describe, expect, it } from 'vitest';

import {
  anchorAt,
  computeLayout,
  currentPageIndex,
  fitWidthZoom,
  PX_PER_PT,
  scrollTopFor,
  visibleRange,
} from './layout';

const letter = { widthPt: 612, heightPt: 792, rotation: 0 };
const pages = Array.from({ length: 500 }, () => letter);

describe('viewer layout', () => {
  it('stacks pages with gaps and swaps size for rotated pages', () => {
    const layout = computeLayout([letter, { ...letter, rotation: 90 }], 1, 10);
    expect(layout.tops).toEqual([10, 812]);
    expect([layout.widths[1], layout.heights[1]]).toEqual([792, 612]);
    expect(layout.totalHeight).toBe(812 + 612 + 10);
    expect(layout.maxWidth).toBe(792);
  });

  it('mounts only visible pages ± 2 for a 500-page document', () => {
    const layout = computeLayout(pages, 1, 10);
    expect(visibleRange(layout, 0, 900)).toEqual({ first: 0, last: 3 });
    const mid = visibleRange(layout, layout.tops[250]!, 900);
    expect(mid).toEqual({ first: 248, last: 253 });
    expect(mid.last - mid.first + 1).toBeLessThanOrEqual(6);
    expect(visibleRange(layout, layout.totalHeight, 900).last).toBe(499);
  });

  it('reports the current page', () => {
    const layout = computeLayout(pages, 1, 10);
    expect(currentPageIndex(layout, layout.tops[42]! + 5, 900)).toBe(42);
  });

  it('keeps the same spot in the document across zoom changes', () => {
    const before = computeLayout(pages, 1);
    const anchor = anchorAt(before, before.tops[100]! + 396);
    expect(anchor.index).toBe(100);
    expect(anchor.fraction).toBeCloseTo(0.5);
    const after = computeLayout(pages, 2);
    expect(scrollTopFor(after, anchor)).toBeCloseTo(after.tops[100]! + 792);
  });

  it('fits page width to the container', () => {
    expect(fitWidthZoom([letter], 612 * PX_PER_PT + 48)).toBeCloseTo(1);
    expect(fitWidthZoom([letter], 10)).toBe(0.25);
  });
});
