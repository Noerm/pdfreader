/** Pure geometry for dropping tiles into a wrapping grid. */

export interface TileRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Gap {
  /** Insertion index 0..rects.length into the tile order. */
  index: number;
  /**
   * The tile edge the gap is next to (same coordinate space as the rects): the left edge of
   * the tile after the gap (`side: 'before'`), or the right edge of the row's last tile
   * (`side: 'after'`). The bar belongs half a grid gap outside this edge.
   */
  x: number;
  side: 'before' | 'after';
  top: number;
  bottom: number;
}

/**
 * The gap nearest the pointer. `rects` are the tiles in display order (rows left to right,
 * top to bottom). The row is the one whose vertical span is nearest `y`; within it the gap
 * is before the first tile whose midpoint is right of `x`, else after the row's last tile.
 */
export function findGap(rects: readonly TileRect[], x: number, y: number): Gap | null {
  if (rects.length === 0) return null;

  // Split into rows: a tile starts a new row when it sits below the previous one.
  const rows: number[][] = [];
  rects.forEach((r, i) => {
    const prev = i > 0 ? rects[i - 1]! : null;
    if (!prev || r.top >= prev.bottom - 1 || r.left < prev.left) rows.push([i]);
    else rows[rows.length - 1]!.push(i);
  });

  const distance = (row: number[]) => {
    const top = Math.min(...row.map((i) => rects[i]!.top));
    const bottom = Math.max(...row.map((i) => rects[i]!.bottom));
    return y < top ? top - y : y > bottom ? y - bottom : 0;
  };
  let row = rows[0]!;
  for (const candidate of rows) if (distance(candidate) < distance(row)) row = candidate;

  for (const i of row) {
    const r = rects[i]!;
    if (x < (r.left + r.right) / 2) return { index: i, x: r.left, side: 'before', top: r.top, bottom: r.bottom };
  }
  const last = row[row.length - 1]!;
  const r = rects[last]!;
  return { index: last + 1, x: r.right, side: 'after', top: r.top, bottom: r.bottom };
}

/** Where to draw the insertion bar: centred in the grid gap next to the tile edge. */
export function insertionBarX(gap: Pick<Gap, 'x' | 'side'>, halfGap: number): number {
  return gap.side === 'before' ? gap.x - halfGap : gap.x + halfGap;
}

/** Pixels per animation frame to scroll when the pointer is `edge`px or closer to a border. */
export function autoScrollStep(y: number, top: number, bottom: number, edge = 40, max = 16): number {
  if (y < top + edge) return -Math.ceil((max * Math.min(edge, top + edge - y)) / edge);
  if (y > bottom - edge) return Math.ceil((max * Math.min(edge, y - (bottom - edge))) / edge);
  return 0;
}
