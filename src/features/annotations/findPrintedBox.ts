import { detectBox, type PixelBox } from '../../canvas/boxDetect';
import { cssToPdfPoint, pdfToCssPoint, type PageTransform, type PdfPoint, type PdfRect } from '../../canvas/coords';
import type { PrintedBox } from '../../plugins/types';

/** Detection limits, in PDF points. */
const MIN_LINE_PT = 5;
const MAX_WIDTH_PT = 600;
const MAX_HEIGHT_PT = 60;

/**
 * Looks for a printed box around `point` on the page's rendered pdf.js canvas. Only unrotated
 * pages: on a rotated page, rows on screen are not rows in PDF space.
 */
export function findPrintedBox(canvas: HTMLCanvasElement, t: PageTransform, point: PdfPoint): PrintedBox | null {
  if (t.rotation % 360 !== 0 || canvas.width === 0) return null;
  const g = canvas.getContext('2d');
  if (!g) return null;

  // Backing-store px per CSS px. Ratio of sizes, so a stretched canvas mid-zoom still maps right.
  const k = canvas.width / t.cssWidth;
  const pxPerPt = t.scale * k;
  const css = pdfToCssPoint(t, point);
  const maxHeight = Math.ceil(MAX_HEIGHT_PT * pxPerPt);
  // A full-width strip around the click, so the whole row of boxes is available.
  const top = Math.max(0, Math.round(css.y * k) - maxHeight - 2);
  const bottom = Math.min(canvas.height, Math.round(css.y * k) + maxHeight + 2);
  if (bottom <= top) return null;
  const img = g.getImageData(0, top, canvas.width, bottom - top);

  const match = detectBox(img, css.x * k, css.y * k - top, {
    minLine: Math.max(4, MIN_LINE_PT * pxPerPt),
    maxWidth: Math.ceil(MAX_WIDTH_PT * pxPerPt),
    maxHeight,
  });
  if (!match) return null;

  const toPdf = (b: PixelBox): PdfRect => {
    const a = cssToPdfPoint(t, b.left / k, (b.bottom + top) / k);
    const c = cssToPdfPoint(t, b.right / k, (b.top + top) / k);
    return { x: a.x, y: a.y, width: c.x - a.x, height: c.y - a.y };
  };
  if (match.kind === 'box') return { cells: match.cells.map(toPdf) };
  const sides = toPdf({ left: match.left, right: match.right, top: 0, bottom: 0 });
  return { cells: [{ x: sides.x, y: point.y, width: sides.width, height: 0 }] };
}
