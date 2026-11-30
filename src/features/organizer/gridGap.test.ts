import { describe, expect, it } from 'vitest';

import { autoScrollStep, findGap, insertionBarX, type TileRect } from './gridGap';
import { fileNameOf, formatSavedNotice } from './savedNotice';

/** 3 columns of 100x150 tiles with 10px gaps; `n` tiles. */
function grid(n: number): TileRect[] {
  return Array.from({ length: n }, (_, i) => {
    const col = i % 3;
    const row = Math.floor(i / 3);
    const left = col * 110;
    const top = row * 160;
    return { left, top, right: left + 100, bottom: top + 150 };
  });
}

describe('findGap', () => {
  it('returns null without tiles', () => {
    expect(findGap([], 10, 10)).toBeNull();
  });

  it('left half of a tile is the gap before it', () => {
    expect(findGap(grid(6), 10, 50)).toMatchObject({ index: 0, x: 0, top: 0, bottom: 150 });
    expect(findGap(grid(6), 120, 50)).toMatchObject({ index: 1, x: 110 });
  });

  it('right half of a tile is the gap after it', () => {
    expect(findGap(grid(6), 80, 50)).toMatchObject({ index: 1, x: 110 });
  });

  it('right of the last tile in a row is the gap after it, shown on that row', () => {
    expect(findGap(grid(6), 300, 50)).toMatchObject({ index: 3, x: 320, top: 0 });
    expect(findGap(grid(6), 500, 200)).toMatchObject({ index: 6, x: 320, top: 160 });
  });

  it('picks the second row', () => {
    expect(findGap(grid(6), 10, 200)).toMatchObject({ index: 3, x: 0, top: 160 });
  });

  it('a short last row: past its end means the very end', () => {
    expect(findGap(grid(4), 250, 200)).toMatchObject({ index: 4, x: 100, top: 160 });
  });

  it('pointer in the gap between rows snaps to the nearer row', () => {
    expect(findGap(grid(6), 10, 152)).toMatchObject({ index: 0, top: 0 });
    expect(findGap(grid(6), 10, 158)).toMatchObject({ index: 3, top: 160 });
  });

  it('above the grid or below it clamps to the first or last row', () => {
    expect(findGap(grid(6), 10, -100)).toMatchObject({ index: 0 });
    expect(findGap(grid(5), 500, 9999)).toMatchObject({ index: 5 });
  });

  it('a single column puts every tile on its own row', () => {
    const rects = [0, 1, 2].map((i) => ({ left: 0, top: i * 160, right: 100, bottom: i * 160 + 150 }));
    expect(findGap(rects, 70, 170)).toMatchObject({ index: 2 });
    expect(findGap(rects, 20, 170)).toMatchObject({ index: 1 });
  });
});

describe('insertion bar', () => {
  it('reports which side of the tile edge the gap is on', () => {
    expect(findGap(grid(6), 10, 50)).toMatchObject({ index: 0, x: 0, side: 'before' });
    expect(findGap(grid(6), 300, 50)).toMatchObject({ index: 3, x: 320, side: 'after' });
  });

  it('sits centred in the grid gap before a tile and after the last tile of a row', () => {
    // Tiles are 10px apart: the bar between tile 0 (right 100) and tile 1 (left 110) is at 105.
    expect(insertionBarX(findGap(grid(6), 120, 50)!, 5)).toBe(105);
    // After the row's last tile (right 320) it is half a gap to the right, not to the left.
    expect(insertionBarX(findGap(grid(6), 300, 50)!, 5)).toBe(325);
    expect(insertionBarX(findGap(grid(4), 250, 200)!, 5)).toBe(105);
  });
});

describe('autoScrollStep', () => {
  it('is 0 away from the edges', () => {
    expect(autoScrollStep(200, 0, 400)).toBe(0);
  });
  it('scrolls up near the top and down near the bottom, faster closer to the edge', () => {
    expect(autoScrollStep(30, 0, 400)).toBeLessThan(0);
    expect(autoScrollStep(0, 0, 400)).toBe(-16);
    expect(autoScrollStep(-50, 0, 400)).toBe(-16);
    expect(autoScrollStep(370, 0, 400)).toBeGreaterThan(0);
    expect(autoScrollStep(400, 0, 400)).toBe(16);
    expect(autoScrollStep(30, 0, 400)).toBeGreaterThan(autoScrollStep(0, 0, 400));
  });
});

describe('formatSavedNotice', () => {
  it('formats name, pages and sizes with one decimal', () => {
    expect(
      formatSavedNotice({
        path: 'C:\\Users\\me\\Documents\\Merged.pdf',
        pageCount: 12,
        inputBytes: 5 * 1024 * 1024 + 300 * 1024,
        bytesWritten: 1024 * 1024 + 50 * 1024,
      }),
    ).toBe('Saved Merged.pdf — 12 pages, 5.3 MB → 1.0 MB');
  });

  it('handles forward slashes and small files', () => {
    expect(formatSavedNotice({ path: '/home/u/out.pdf', pageCount: 1, inputBytes: 2000, bytesWritten: 1000 })).toBe(
      'Saved out.pdf — 1 pages, 0.0 MB → 0.0 MB',
    );
  });

  it('fileNameOf', () => {
    expect(fileNameOf('a/b\\c.pdf')).toBe('c.pdf');
    expect(fileNameOf('c.pdf')).toBe('c.pdf');
  });
});
