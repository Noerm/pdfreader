/**
 * Canonical primitive contract — mirrors src-tauri/engine/src/primitives.rs. Change both together.
 *
 * Coordinates: PDF user-space points (72/in), origin bottom-left, y up, unrotated page.
 * `page`: 1-based page number in the SOURCE document (stable across reorders/deletes).
 */

export type Rgb = readonly [r: number, g: number, b: number];
export type Rgba = readonly [r: number, g: number, b: number, a: number];
export type BlendMode = 'normal' | 'multiply';
export type LineCap = 'butt' | 'round' | 'square';
export type LineJoin = 'miter' | 'round' | 'bevel';
export type StandardFont = 'helvetica' | 'courier' | 'times';
export type ImageFormat = 'png' | 'jpeg';

export interface RectPrimitive {
  kind: 'rect';
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  fillRgba?: Rgba | null;
  strokeRgba?: Rgba | null;
  strokeWidth?: number;
  blendMode?: BlendMode;
}

export interface PathPrimitive {
  kind: 'path';
  page: number;
  points: ReadonlyArray<readonly [x: number, y: number]>;
  strokeRgba: Rgba;
  strokeWidth: number;
  lineCap?: LineCap;
  /** Default 'round'. */
  lineJoin?: LineJoin;
  closed?: boolean;
}

/** `(x, y)` is the TOP-LEFT corner of the box; text wraps to `width`. */
export interface TextPrimitive {
  kind: 'text';
  page: number;
  x: number;
  y: number;
  width: number;
  text: string;
  fontFamily?: StandardFont;
  fontSize: number;
  colorRgb: Rgb;
  /** Multiplier of fontSize. Default 1.2. */
  lineHeight?: number;
  /** Extra points after every character (PDF `Tc`). Default 0. */
  letterSpacing?: number;
  /** Bold / Oblique variant of the base-14 font. Default false. */
  bold?: boolean;
  italic?: boolean;
  /** Degrees counter-clockwise about the anchor `(x, y)`. Valid if finite and |rotation| <= 360. Default 0. */
  rotation?: number;
  /** Fill opacity, 0..=1. Default 1. */
  opacity?: number;
}

export interface ImagePrimitive {
  kind: 'image';
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  dataBase64: string;
  format: ImageFormat;
}

export type DrawPrimitive = RectPrimitive | PathPrimitive | TextPrimitive | ImagePrimitive;

/** `rotate`/`delete` use source page numbers; `reorder` uses 1-based current positions, applied in order. */
export type PageOp =
  | { op: 'rotate'; page: number; degrees: number }
  | { op: 'delete'; page: number }
  | { op: 'reorder'; from: number; to: number };

export interface PageOpPrimitive {
  kind: 'pageOp';
  op: PageOp;
}

/** The full set of 5 primitives the backend understands. */
export type RustPrimitive = DrawPrimitive | PageOpPrimitive;

export function splitPrimitives(list: readonly RustPrimitive[]): {
  primitives: DrawPrimitive[];
  pageOps: PageOp[];
} {
  const primitives: DrawPrimitive[] = [];
  const pageOps: PageOp[] = [];
  for (const p of list) {
    if (p.kind === 'pageOp') pageOps.push(p.op);
    else primitives.push(p);
  }
  return { primitives, pageOps };
}

const MAX_COORD = 1e5;
const LINE_JOINS: readonly LineJoin[] = ['miter', 'round', 'bevel'];

/**
 * Same rules as the Rust validator, so bad output from a plugin is caught at the source
 * (with the tool's name) instead of failing the whole export. Returns an error message or null.
 */
export function validatePrimitive(p: DrawPrimitive, pageCount: number): string | null {
  const coord = (name: string, v: number) =>
    Number.isFinite(v) && Math.abs(v) <= MAX_COORD ? null : `${name} must be finite within ±${MAX_COORD}`;
  const positive = (name: string, v: number) => coord(name, v) ?? (v > 0 ? null : `${name} must be > 0`);
  const color = (name: string, c: readonly number[]) =>
    c.every((v) => Number.isFinite(v) && v >= 0 && v <= 1) ? null : `${name} components must be within 0..1`;
  const first = (...checks: (string | null)[]) => checks.find((c) => c !== null) ?? null;

  if (!Number.isInteger(p.page) || p.page < 1 || p.page > pageCount) {
    return `page ${p.page} out of range 1..${pageCount}`;
  }
  switch (p.kind) {
    case 'rect':
      if (!p.fillRgba && !p.strokeRgba) return 'rect needs fillRgba and/or strokeRgba';
      return first(
        coord('x', p.x),
        coord('y', p.y),
        positive('width', p.width),
        positive('height', p.height),
        p.fillRgba ? color('fillRgba', p.fillRgba) : null,
        p.strokeRgba ? color('strokeRgba', p.strokeRgba) : null,
        p.strokeRgba ? positive('strokeWidth', p.strokeWidth ?? 0) : null,
      );
    case 'path':
      if (p.points.length === 0) return 'path needs at least one point';
      if (p.lineJoin !== undefined && !LINE_JOINS.includes(p.lineJoin)) return 'lineJoin must be miter, round or bevel';
      return first(
        ...p.points.flatMap(([x, y]) => [coord('point.x', x), coord('point.y', y)]),
        color('strokeRgba', p.strokeRgba),
        positive('strokeWidth', p.strokeWidth),
      );
    case 'text':
      if (!(p.fontSize >= 1 && p.fontSize <= 500)) return 'fontSize must be within 1..500';
      if (p.lineHeight !== undefined && !(p.lineHeight >= 0.5 && p.lineHeight <= 5)) {
        return 'lineHeight must be within 0.5..5';
      }
      if (p.letterSpacing !== undefined && !(p.letterSpacing >= -10 && p.letterSpacing <= 100)) {
        return 'letterSpacing must be within -10..100';
      }
      if (p.rotation !== undefined && !(Number.isFinite(p.rotation) && Math.abs(p.rotation) <= 360)) {
        return 'rotation must be within ±360';
      }
      if (p.opacity !== undefined && !(p.opacity >= 0 && p.opacity <= 1)) {
        return 'opacity must be within 0..1';
      }
      return first(coord('x', p.x), coord('y', p.y), positive('width', p.width), color('colorRgb', p.colorRgb));
    case 'image':
      if (p.dataBase64.length === 0) return 'image data is empty';
      return first(coord('x', p.x), coord('y', p.y), positive('width', p.width), positive('height', p.height));
  }
}
