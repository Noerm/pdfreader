/** Pure page-layout math for the virtualized viewer (unit-tested, no DOM). */

/** CSS px per PDF point at 100% zoom: a page shows at its physical size. */
export const PX_PER_PT = 96 / 72;
export const PAGE_GAP_PX = 12;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;

export interface PageSize {
  /** Crop-box size in points, before rotation. */
  widthPt: number;
  heightPt: number;
  rotation: number;
}

export interface PageLayout {
  /** CSS px, after rotation. */
  widths: number[];
  heights: number[];
  /** Top of each page in the scroll content. */
  tops: number[];
  totalHeight: number;
  maxWidth: number;
}

export function displaySize(p: PageSize, scale: number): { width: number; height: number } {
  const quarterTurn = ((p.rotation % 180) + 180) % 180 === 90;
  const w = (quarterTurn ? p.heightPt : p.widthPt) * scale;
  const h = (quarterTurn ? p.widthPt : p.heightPt) * scale;
  return { width: w, height: h };
}

export function computeLayout(pages: readonly PageSize[], scale: number, gap = PAGE_GAP_PX): PageLayout {
  const widths: number[] = [];
  const heights: number[] = [];
  const tops: number[] = [];
  let y = gap;
  let maxWidth = 0;
  for (const p of pages) {
    const { width, height } = displaySize(p, scale);
    widths.push(width);
    heights.push(height);
    tops.push(y);
    y += height + gap;
    maxWidth = Math.max(maxWidth, width);
  }
  return { widths, heights, tops, totalHeight: y, maxWidth };
}

/** Index of the last page whose top is <= y (binary search). */
export function pageIndexAt(layout: PageLayout, y: number): number {
  let lo = 0;
  let hi = layout.tops.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (layout.tops[mid]! <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** 0-based inclusive range of pages to mount: everything intersecting the viewport ± `buffer` pages. */
export function visibleRange(
  layout: PageLayout,
  scrollTop: number,
  viewportHeight: number,
  buffer = 2,
): { first: number; last: number } {
  const count = layout.tops.length;
  if (count === 0) return { first: 0, last: -1 };
  const first = pageIndexAt(layout, scrollTop);
  const last = pageIndexAt(layout, scrollTop + viewportHeight);
  return { first: Math.max(0, first - buffer), last: Math.min(count - 1, last + buffer) };
}

/** The page that occupies most of the viewport's upper half — shown as "current page". */
export function currentPageIndex(layout: PageLayout, scrollTop: number, viewportHeight: number): number {
  return pageIndexAt(layout, scrollTop + viewportHeight / 3);
}

/** Scroll anchor that survives a zoom change: page index + fraction into that page. */
export interface ScrollAnchor {
  index: number;
  fraction: number;
}

export function anchorAt(layout: PageLayout, scrollTop: number): ScrollAnchor {
  const index = Math.max(0, pageIndexAt(layout, scrollTop));
  const height = layout.heights[index] ?? 1;
  return { index, fraction: (scrollTop - (layout.tops[index] ?? 0)) / height };
}

export function scrollTopFor(layout: PageLayout, anchor: ScrollAnchor): number {
  return (layout.tops[anchor.index] ?? 0) + anchor.fraction * (layout.heights[anchor.index] ?? 0);
}

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** Zoom at which the widest page fills `containerWidth` (minus padding). */
export function fitWidthZoom(pages: readonly PageSize[], containerWidth: number, padding = 48): number {
  const widest = Math.max(...pages.map((p) => displaySize(p, PX_PER_PT).width), 1);
  return clampZoom((containerWidth - padding) / widest);
}
