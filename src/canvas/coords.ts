/**
 * Coordinate spaces:
 *   PDF user space (pt, bottom-left origin, y up, unrotated)  — annotations are stored here
 *     → CSS px (page element, top-left origin)               — layout, pointer events
 *       → backing-store px (canvas.width/height)            — rasterization, × effective DPR
 *
 * `createPageTransform` reproduces pdf.js `PageViewport.transform` exactly, so overlay
 * canvases line up with the pdf.js-rendered page at every zoom and rotation.
 */

/** Affine matrix [a, b, c, d, e, f]: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Matrix = readonly [number, number, number, number, number, number];

export interface PdfPoint {
  x: number;
  y: number;
}

/** Axis-aligned rect in PDF space; (x, y) is the lower-left corner. */
export interface PdfRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CssRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PageGeometryInput {
  /** Crop box [x0, y0, x1, y1] — what pdf.js calls `view`. */
  viewBox: readonly [number, number, number, number];
  /** Page /Rotate plus any view rotation, multiple of 90. */
  rotation: number;
}

export interface PageTransform {
  scale: number;
  rotation: number;
  cssWidth: number;
  cssHeight: number;
  pdfToCss: Matrix;
  cssToPdf: Matrix;
}

export function createPageTransform(geom: PageGeometryInput, scale: number): PageTransform {
  const [x0, y0, x1, y1] = geom.viewBox;
  const rotation = ((geom.rotation % 360) + 360) % 360;
  const centerX = (x0 + x1) / 2;
  const centerY = (y0 + y1) / 2;

  let a: number, b: number, c: number, d: number;
  switch (rotation) {
    case 90:
      [a, b, c, d] = [0, 1, 1, 0];
      break;
    case 180:
      [a, b, c, d] = [-1, 0, 0, 1];
      break;
    case 270:
      [a, b, c, d] = [0, -1, -1, 0];
      break;
    case 0:
      [a, b, c, d] = [1, 0, 0, -1];
      break;
    default:
      throw new Error(`rotation must be a multiple of 90, got ${geom.rotation}`);
  }

  let offsetX: number, offsetY: number, cssWidth: number, cssHeight: number;
  if (a === 0) {
    offsetX = Math.abs(centerY - y0) * scale;
    offsetY = Math.abs(centerX - x0) * scale;
    cssWidth = Math.abs(y1 - y0) * scale;
    cssHeight = Math.abs(x1 - x0) * scale;
  } else {
    offsetX = Math.abs(centerX - x0) * scale;
    offsetY = Math.abs(centerY - y0) * scale;
    cssWidth = Math.abs(x1 - x0) * scale;
    cssHeight = Math.abs(y1 - y0) * scale;
  }

  const pdfToCss: Matrix = [
    a * scale,
    b * scale,
    c * scale,
    d * scale,
    offsetX - a * scale * centerX - c * scale * centerY,
    offsetY - b * scale * centerX - d * scale * centerY,
  ];
  return { scale, rotation, cssWidth, cssHeight, pdfToCss, cssToPdf: invert(pdfToCss) };
}

export function apply(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function multiply(m: Matrix, n: Matrix): Matrix {
  // Result applies n first, then m.
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function invert(m: Matrix): Matrix {
  const det = m[0] * m[3] - m[1] * m[2];
  if (det === 0) throw new Error('matrix is not invertible');
  return [
    m[3] / det,
    -m[1] / det,
    -m[2] / det,
    m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det,
    (m[1] * m[4] - m[0] * m[5]) / det,
  ];
}

export function pdfToCssPoint(t: PageTransform, p: PdfPoint): { x: number; y: number } {
  const [x, y] = apply(t.pdfToCss, p.x, p.y);
  return { x, y };
}

export function cssToPdfPoint(t: PageTransform, x: number, y: number): PdfPoint {
  const [px, py] = apply(t.cssToPdf, x, y);
  return { x: px, y: py };
}

/** Pointer → PDF. `pageRect` is the page element's getBoundingClientRect(). */
export function clientToPdf(
  clientX: number,
  clientY: number,
  pageRect: { left: number; top: number },
  t: PageTransform,
): PdfPoint {
  return cssToPdfPoint(t, clientX - pageRect.left, clientY - pageRect.top);
}

export function pdfRectToCss(t: PageTransform, r: PdfRect): CssRect {
  const [ax, ay] = apply(t.pdfToCss, r.x, r.y);
  const [bx, by] = apply(t.pdfToCss, r.x + r.width, r.y + r.height);
  return {
    left: Math.min(ax, bx),
    top: Math.min(ay, by),
    width: Math.abs(bx - ax),
    height: Math.abs(by - ay),
  };
}

/** Normalized rect spanning two PDF points (drag start/end). */
export function rectFromPoints(a: PdfPoint, b: PdfPoint): PdfRect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

/** Default cap keeps a single page canvas ≤ 64 MB (4 bytes/px). */
export const DEFAULT_MAX_CANVAS_PIXELS = 16_777_216;

export interface BackingStore {
  width: number;
  height: number;
  /** DPR actually used; lower than requested when the pixel cap kicks in. */
  effectiveDpr: number;
}

export function backingStoreSize(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number,
  maxPixels = DEFAULT_MAX_CANVAS_PIXELS,
): BackingStore {
  let dpr = Math.max(devicePixelRatio, 0.1);
  const pixels = cssWidth * cssHeight * dpr * dpr;
  if (pixels > maxPixels) dpr *= Math.sqrt(maxPixels / pixels);
  return {
    width: Math.max(1, Math.floor(cssWidth * dpr)),
    height: Math.max(1, Math.floor(cssHeight * dpr)),
    effectiveDpr: dpr,
  };
}

/**
 * Matrix for `ctx.setTransform(...)` so drawing commands use PDF points directly.
 * Line widths and font sizes in pt then scale with zoom and DPR automatically.
 */
export function canvasTransformForPdf(t: PageTransform, effectiveDpr: number): Matrix {
  return multiply([effectiveDpr, 0, 0, effectiveDpr, 0, 0], t.pdfToCss);
}
