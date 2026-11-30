/** Helpers shared by the built-in tools. Third-party tools may use them too. */

import { rectFromPoints, type PdfPoint, type PdfRect } from '../../canvas/coords';
import type { Rgb } from '../primitives';
import type { AnnotationBase, AnnotationJSON, ToolContext, ToolPointerEvent, ToolSession } from '../types';

/** Drag-out-a-rectangle gesture. `build` returns null to discard (e.g. too small). */
export function dragRectSession(
  ctx: ToolContext,
  build: (page: number, rect: PdfRect, isFinal: boolean) => AnnotationBase | null,
): ToolSession {
  let start: { page: number; point: PdfPoint } | null = null;

  const rectTo = (e: ToolPointerEvent) => clampRect(rectFromPoints(start!.point, e.point), ctx.pageBounds(start!.page));

  return {
    onPointerDown(e) {
      start = { page: e.page, point: e.point };
    },
    onPointerMove(e) {
      if (!start || e.page !== start.page) return;
      ctx.setPreview(build(start.page, rectTo(e), false));
    },
    onPointerUp(e) {
      if (!start) return;
      const annotation = e.page === start.page ? build(start.page, rectTo(e), true) : null;
      ctx.setPreview(null);
      if (annotation) ctx.commit(annotation);
      start = null;
    },
    onCancel() {
      start = null;
      ctx.setPreview(null);
    },
  };
}

export function clampRect(r: PdfRect, bounds: PdfRect): PdfRect {
  const x0 = Math.max(r.x, bounds.x);
  const y0 = Math.max(r.y, bounds.y);
  const x1 = Math.min(r.x + r.width, bounds.x + bounds.width);
  const y1 = Math.min(r.y + r.height, bounds.y + bounds.height);
  return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
}

export function rectContains(r: PdfRect, p: PdfPoint, tolerance = 0): boolean {
  return (
    p.x >= r.x - tolerance &&
    p.x <= r.x + r.width + tolerance &&
    p.y >= r.y - tolerance &&
    p.y <= r.y + r.height + tolerance
  );
}

export function unionRects(rects: readonly PdfRect[]): PdfRect {
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.width));
  const y1 = Math.max(...rects.map((r) => r.y + r.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function cssColor([r, g, b]: Rgb, alpha = 1): string {
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${alpha})`;
}

// ---- deserialize guards: throw with a precise message ----

export function expectNumber(json: AnnotationJSON, key: string): number {
  const v = json[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`"${key}" must be a finite number`);
  return v;
}

export function expectString(json: AnnotationJSON, key: string): string {
  const v = json[key];
  if (typeof v !== 'string') throw new Error(`"${key}" must be a string`);
  return v;
}

export function expectRgb(json: AnnotationJSON, key: string): Rgb {
  const v = json[key];
  if (!Array.isArray(v) || v.length !== 3 || !v.every((c) => typeof c === 'number' && c >= 0 && c <= 1)) {
    throw new Error(`"${key}" must be [r, g, b] in 0..1`);
  }
  return [v[0], v[1], v[2]];
}

export function expectRect(value: unknown, key: string): PdfRect {
  const r = value as Partial<PdfRect> | null;
  if (
    !r ||
    typeof r !== 'object' ||
    ![r.x, r.y, r.width, r.height].every((n) => typeof n === 'number' && Number.isFinite(n))
  ) {
    throw new Error(`"${key}" must be {x, y, width, height}`);
  }
  return { x: r.x!, y: r.y!, width: r.width!, height: r.height! };
}

export function expectSchema(json: AnnotationJSON, supported: number): void {
  if (json.schemaVersion > supported) {
    throw new Error(`schemaVersion ${json.schemaVersion} is newer than supported ${supported}`);
  }
}

/** Copies the base fields; tools spread their own fields on top. */
export function baseOf(json: AnnotationJSON) {
  return {
    id: json.id,
    tool: json.tool,
    page: json.page,
    schemaVersion: json.schemaVersion,
    createdAt: json.createdAt,
  };
}
