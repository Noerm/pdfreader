/**
 * Finds printed boxes (form cells, one-letter-per-box rows) on a rendered page image by looking
 * for dark border lines around a point. Works for vector and scanned PDFs alike.
 * Pixel space: x right, y down.
 */

export interface PixelImage {
  width: number;
  height: number;
  /** RGBA, row-major (ImageData layout). */
  data: Uint8ClampedArray | Uint8Array;
}

/** Inside of a box, excluding its border: [left, right) × [top, bottom). */
export interface PixelBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface DetectOptions {
  /** Shortest dark run accepted as a border line, px. Shorter marks are treated as text. */
  minLine: number;
  /** Farthest a side border may be from the point, px. */
  maxWidth: number;
  /** Farthest the top/bottom border may be from the point, px. */
  maxHeight: number;
}

export type BoxMatch =
  /** `cells[0]` holds the point; further cells are equal boxes continuing the row to the right. */
  | { kind: 'box'; cells: PixelBox[] }
  /** Only the side borders were found (e.g. a tall multi-line box): use the width only. */
  | { kind: 'columns'; left: number; right: number };

/**
 * Luminance this much below the box's own background counts as ink. Relative, so thin grey
 * borders anti-aliased to near-white at low zoom still count, and shaded boxes work too.
 */
const CONTRAST = 24;
/** Fraction of a box edge that must be inked for the edge to count as a border. */
const COVERAGE = 0.9;
/** Allowed width difference between neighbouring cells of a row. */
const CELL_TOLERANCE = 0.15;
const MAX_CELLS = 60;

export function detectBox(img: PixelImage, x: number, y: number, opts: DetectOptions): BoxMatch | null {
  x = Math.round(x);
  y = Math.round(y);
  const inside = (px: number, py: number) => px >= 0 && py >= 0 && px < img.width && py < img.height;
  const luminance = (px: number, py: number) => {
    const i = (py * img.width + px) * 4;
    return 0.299 * img.data[i]! + 0.587 * img.data[i + 1]! + 0.114 * img.data[i + 2]!;
  };
  if (!inside(x, y)) return null;
  // The click lands on the box's background (clicking right on ink finds nothing).
  const ink = luminance(x, y) - CONTRAST;
  const dark = (px: number, py: number) => inside(px, py) && luminance(px, py) < ink;
  // Length of the ink run through a pixel along one axis, bridging single-pixel gaps.
  const run = (px: number, py: number, dx: number, dy: number) => {
    let length = 1;
    for (const sign of [-1, 1]) {
      let gap = 0;
      for (let d = 1; inside(px + sign * d * dx, py + sign * d * dy); d++) {
        if (dark(px + sign * d * dx, py + sign * d * dy)) {
          length += 1 + gap;
          gap = 0;
        } else if (++gap > 1) break;
      }
    }
    return length;
  };
  const vRun = (px: number, py: number) => run(px, py, 0, 1);
  const hRun = (px: number, py: number) => run(px, py, 1, 0);
  const scan = (from: number, step: 1 | -1, limit: number, isBorder: (p: number) => boolean) => {
    for (let d = 1; d <= limit; d++) {
      if (isBorder(from + step * d)) return from + step * d;
    }
    return null;
  };
  // Inked fraction of a border line, allowing it to be off by a pixel (anti-aliasing).
  const coverage = (fixed: number, from: number, to: number, vertical: boolean) => {
    if (to <= from) return 0;
    let hits = 0;
    for (let p = from; p < to; p++) {
      const hit = vertical
        ? dark(fixed - 1, p) || dark(fixed, p) || dark(fixed + 1, p)
        : dark(p, fixed - 1) || dark(p, fixed) || dark(p, fixed + 1);
      if (hit) hits++;
    }
    return hits / (to - from);
  };
  const isClosed = (b: PixelBox) =>
    coverage(b.left - 1, b.top, b.bottom, true) >= COVERAGE &&
    coverage(b.right, b.top, b.bottom, true) >= COVERAGE &&
    coverage(b.top - 1, b.left, b.right, false) >= COVERAGE &&
    coverage(b.bottom, b.left, b.right, false) >= COVERAGE;

  const leftLine = scan(x, -1, opts.maxWidth, (px) => dark(px, y) && vRun(px, y) >= opts.minLine);
  const rightLine = scan(x, 1, opts.maxWidth, (px) => dark(px, y) && vRun(px, y) >= opts.minLine);
  if (leftLine === null || rightLine === null) return null;
  const topLine = scan(y, -1, opts.maxHeight, (py) => dark(x, py) && hRun(x, py) >= opts.minLine);
  const bottomLine = scan(y, 1, opts.maxHeight, (py) => dark(x, py) && hRun(x, py) >= opts.minLine);

  if (topLine !== null && bottomLine !== null) {
    const cell = { left: leftLine + 1, right: rightLine, top: topLine + 1, bottom: bottomLine };
    if (isClosed(cell)) return { kind: 'box', cells: extendRow(cell) };
  }
  // Side borders alone must be clearly longer than letters to be trusted.
  if (vRun(leftLine, y) >= 3 * opts.minLine && vRun(rightLine, y) >= 3 * opts.minLine) {
    return { kind: 'columns', left: leftLine + 1, right: rightLine };
  }
  return null;

  function extendRow(first: PixelBox): PixelBox[] {
    const cells = [first];
    const width = first.right - first.left;
    const midY = Math.round((first.top + first.bottom) / 2);
    while (cells.length < MAX_CELLS) {
      const prev = cells[cells.length - 1]!;
      // Step over the shared border to the next cell's inside.
      let left = prev.right;
      while (dark(left, midY) && left - prev.right <= width / 2) left++;
      if (dark(left, midY)) break;
      const rightLine = scan(left - 1, 1, Math.ceil(width * (1 + CELL_TOLERANCE)) + 1, (px) => dark(px, midY));
      if (rightLine === null) break;
      const next = { left, right: rightLine, top: first.top, bottom: first.bottom };
      if (Math.abs(next.right - next.left - width) > Math.max(2, CELL_TOLERANCE * width) || !isClosed(next)) break;
      cells.push(next);
    }
    return cells;
  }
}
