/**
 * Plugin contract. A tool owns one annotation type end-to-end: input handling, preview
 * rendering, hit-testing, persistence, and compilation to backend primitives.
 *
 * Everything a tool sees is in PDF user space (points, bottom-left origin). The host converts
 * pointer events and sets up the canvas transform; tools never deal with zoom or DPR.
 */

import type { PdfPoint, PdfRect } from '../canvas/coords';
import type { DrawPrimitive, ImageFormat, Rgb, StandardFont } from './primitives';

/** Fields every annotation has. Tool-specific fields are added by extending this. */
export interface AnnotationBase {
  id: string;
  /** EditorTool.meta.id that owns this annotation. */
  tool: string;
  /** 1-based SOURCE page number. */
  page: number;
  /** Per-tool schema version, for migrations in deserialize(). */
  schemaVersion: number;
  createdAt: number;
}

/** Canonical persisted form (drafts). Must be plain JSON. */
export type AnnotationJSON = AnnotationBase & Record<string, unknown>;

export interface ToolMeta {
  id: string;
  label: string;
  /** Icon name from the app icon set. */
  icon: string;
  /** Single key, e.g. "h". Must be unique across registered tools. */
  shortcut?: string;
  cursor?: string;
  description?: string;
  /** false = launched from its own UI, not the tool row; default true. */
  inToolbar?: boolean;
}

export interface ToolPointerEvent {
  page: number;
  /** Already converted to PDF points. */
  point: PdfPoint;
  /** 0..1; 0.5 for devices without pressure. */
  pressure: number;
  pointerType: 'mouse' | 'pen' | 'touch';
  shiftKey: boolean;
  altKey: boolean;
  timeStamp: number;
}

/** Current toolbar style; tools read what they need. */
export interface ToolStyle {
  color: Rgb;
  strokeWidth: number;
  fontSize: number;
  /** Text tools: font and extra points after every character. */
  font: StandardFont;
  letterSpacing: number;
  bold: boolean;
  italic: boolean;
  opacity: number;
  /** Shape tools: fill with `color` instead of outlining. */
  fillShapes: boolean;
  /** Signature / image tool: make the paper behind a new image transparent. */
  transparentImages: boolean;
}

export interface PickedImage {
  dataBase64: string;
  format: ImageFormat;
  /** Natural size in pixels. */
  width: number;
  height: number;
}

/** How the inline editor should look, so typing matches the final rendering. */
export interface TextEditorLook {
  font: StandardFont;
  /** Points. */
  fontSize: number;
  lineHeight: number;
  /** Points. */
  letterSpacing: number;
  bold: boolean;
  italic: boolean;
  color: Rgb;
}

/** Host services available to an active tool. */
export interface ToolContext {
  readonly style: ToolStyle;
  newId(): string;
  /** Crop box of a page in PDF space, for clamping. */
  pageBounds(page: number): PdfRect;
  /** Shows an in-progress annotation on the live layer (null clears it). Cheap; call per move. */
  setPreview(annotation: AnnotationBase | null): void;
  /**
   * Finalizes an annotation. The host wraps this in an undoable AddAnnotation command.
   * `select` leaves it selected, so toolbar style changes apply to it straight away.
   */
  commit(annotation: AnnotationBase, opts?: { select?: boolean }): void;
  /**
   * Inline text editor over a PDF-space rect (top-left anchored; it grows downward while typing).
   * `caret` is where the cursor starts in `initial` (default: the end). Resolves null when cancelled.
   */
  editText(
    page: number,
    rect: PdfRect,
    initial: string,
    look?: TextEditorLook,
    caret?: number,
  ): Promise<string | null>;
  /** Native image picker (PNG/JPEG). Resolves null when cancelled. */
  pickImage(): Promise<PickedImage | null>;
  /**
   * The box printed on the page around a point (form cell, character boxes), found from the
   * rendered page. Null when there is none, or the user turned box fitting off.
   */
  findBox(page: number, point: PdfPoint): PrintedBox | null;
}

/** A box printed on the page, in PDF space. Rects are the inside, excluding the border. */
export interface PrintedBox {
  /**
   * The box that was clicked first, then any equal boxes continuing the row to its right
   * (one-letter-per-box fields). Rects have height 0 when only the side borders were found.
   */
  cells: PdfRect[];
}

/** Per-activation state lives in the session, never in module scope. */
export interface ToolSession {
  onPointerDown?(e: ToolPointerEvent): void;
  onPointerMove?(e: ToolPointerEvent): void;
  onPointerUp?(e: ToolPointerEvent): void;
  /** Escape pressed or tool switched mid-gesture. */
  onCancel?(): void;
  dispose?(): void;
}

export interface RenderView {
  /** CSS px per PDF point (zoom). Useful for constant-on-screen sizes like handles. */
  scale: number;
  /** Ask the host to redraw (e.g. after an image finished decoding). */
  requestRedraw(): void;
}

export interface ResizeHandle {
  id: string;
  /** Centre of the handle in PDF space. */
  point: PdfPoint;
  /** CSS cursor shown over the handle, e.g. "ew-resize". */
  cursor: string;
}

// Methods (not arrow properties) on purpose: method parameters are bivariant, so an
// EditorTool<HighlightAnnotation> can be stored in the registry as EditorTool<AnnotationBase>.
export interface EditorTool<A extends AnnotationBase = AnnotationBase> {
  readonly meta: ToolMeta;

  activate(ctx: ToolContext): ToolSession;

  /** Draws the annotation. `g` is already transformed to PDF space (y up). */
  render(g: CanvasRenderingContext2D, annotation: A, view: RenderView): void;
  hitTest(annotation: A, point: PdfPoint, tolerancePt: number): boolean;
  bounds(annotation: A): PdfRect;
  /**
   * Optional: the exact selection outline (a polygon in PDF space) grown by `padPt`, for shapes
   * the axis-aligned `bounds` box would overstate, e.g. rotated ones.
   */
  outline?(annotation: A, padPt: number): PdfPoint[];

  /** Returns a copy moved by (dx, dy) PDF points. Optional: tools without it can't be dragged. */
  translate?(annotation: A, dx: number, dy: number): A;
  /** Grab points shown while selected. Optional: tools without it can't be resized. */
  resizeHandles?(annotation: A): ResizeHandle[];
  /** Returns a copy with handle `handleId` dragged by (dx, dy) PDF points from `annotation`. */
  resize?(annotation: A, handleId: string, dx: number, dy: number): A;
  /**
   * Opens the tool's own editor for an existing annotation (e.g. retyping a text box). `at` is
   * where the user clicked, if they did (e.g. to put the text cursor there).
   * Resolves to the updated annotation, `null` for no change, or `'delete'` to remove it.
   */
  edit?(annotation: A, ctx: ToolContext, at?: PdfPoint): Promise<A | null | 'delete'>;

  serialize(annotation: A): AnnotationJSON;
  /** Validates and migrates. Throws on invalid input. */
  deserialize(json: AnnotationJSON): A;

  /**
   * The only bridge to Rust. Returns drawing primitives only — page structure changes are
   * page ops owned by the document store, not by annotation tools.
   */
  compileToPrimitives(annotation: A): DrawPrimitive[];
}
