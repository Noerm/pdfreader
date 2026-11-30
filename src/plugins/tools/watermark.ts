import type { PdfPoint, PdfRect } from '../../canvas/coords';
import { charWidth, FONT_ASCENT, FONT_CSS, measureText } from '../../canvas/standardFonts';
import type { DrawPrimitive, Rgb } from '../primitives';
import type { AnnotationBase, EditorTool } from '../types';
import { baseOf, cssColor, expectNumber, expectRgb, expectSchema, expectString } from './shared';

export type WatermarkStyle = 'diagonal' | 'stamp';

/**
 * One page's watermark or rubber stamp. Copies made together by the dialog share `groupId`.
 * `(cx, cy)` is the centre of the text block; `rotation` is degrees counter-clockwise about it.
 */
export interface WatermarkAnnotation extends AnnotationBase {
  tool: 'watermark';
  groupId: string;
  style: WatermarkStyle;
  text: string;
  cx: number;
  cy: number;
  fontSize: number;
  rotation: number;
  color: Rgb;
  /** 0..1 */
  opacity: number;
  /** Rotation / fontSize were Auto: editing reopens them as Auto and recomputes them per page. */
  autoRotation: boolean;
  autoSize: boolean;
}

/** What the dialog picks; applied to every chosen page. */
export interface WatermarkLook {
  style: WatermarkStyle;
  text: string;
  color: Rgb;
  opacity: number;
  /** null = auto (diagonal: corner-to-corner; stamp: -8). */
  rotation: number | null;
  /** null = auto (diagonal: fit 80% of diagonal, or 90% of the page at a manual angle; stamp: 28). */
  fontSize: number | null;
}

export const STAMP_DEFAULTS: {
  color: Rgb;
  opacity: number;
  rotation: number;
  fontSize: number;
} = {
  color: [0.8, 0.1, 0.1],
  opacity: 0.85,
  rotation: -8,
  fontSize: 28,
};

export const DIAGONAL_DEFAULTS: { color: Rgb; opacity: number } = {
  color: [0.5, 0.5, 0.5],
  opacity: 0.2,
};

const SCHEMA = 1;
const FONT = 'helvetica';
const LINE_HEIGHT = 1.2;
/** Stamp distance from the page edges. */
const STAMP_INSET_PT = 36;
/** A diagonal's text spans this share of the page diagonal. */
const DIAGONAL_FILL = 0.8;
/** A diagonal's text block is at most this share of the page's short side tall. */
const DIAGONAL_HEIGHT_SHARE = 0.5;
/** With a manual angle, Auto size fits the rotated block into this share of the displayed page. */
const PAGE_FIT = 0.9;
const MIN_FONT_SIZE = 1;
const MAX_FONT_SIZE = 500;
const STAMP_PAD = 0.4;
const DIAGONAL_PAD = 0.1;
const STAMP_BORDER = 0.08;

const toRad = (deg: number) => (deg * Math.PI) / 180;

/**
 * Lines as the engine draws them: its wrapper drops leading/trailing spaces, so trim here too
 * (otherwise the export shifts against the screen). Trailing empty lines would only move the
 * centre, so drop them; interior empty lines stay. Always at least one line.
 */
function splitLines(text: string): string[] {
  const lines = text.split('\n').map((line) => line.trim());
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Widest line at `fontSize`. */
function blockWidth(lines: readonly string[], fontSize: number): number {
  return Math.max(0, ...lines.map((line) => measureText(line, FONT, fontSize, 0, true)));
}

/**
 * The single source of truth for where everything sits; render, hitTest, bounds and compile
 * all read from it so the screen can't drift from the export. Local frame: centred on
 * (cx, cy), y up, rotated by `rotation`.
 */
function layout(a: WatermarkAnnotation) {
  const lines = splitLines(a.text);
  const step = LINE_HEIGHT * a.fontSize;
  const widths = lines.map((line) => measureText(line, FONT, a.fontSize, 0, true));
  const W = Math.max(0, ...widths);
  const H = lines.length * step;
  const pad = (a.style === 'stamp' ? STAMP_PAD : DIAGONAL_PAD) * a.fontSize;
  const halfW = W / 2 + pad;
  const halfH = H / 2 + pad;
  /** Half the stamp border's stroke, which sits outside the padded box. */
  const strokeHalf = a.style === 'stamp' ? (STAMP_BORDER * a.fontSize) / 2 : 0;
  const rad = toRad(a.rotation);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const toWorld = (lx: number, ly: number): PdfPoint => ({
    x: a.cx + cos * lx - sin * ly,
    y: a.cy + sin * lx + cos * ly,
  });
  return {
    lines,
    widths,
    step,
    H,
    halfW,
    halfH,
    strokeHalf,
    rad,
    cos,
    sin,
    /** Local top-left of line i. */
    lineTopLeft: (i: number) => ({ x: -widths[i]! / 2, y: H / 2 - i * step }),
    toWorld,
    /** Rotated box corners, counter-clockwise from bottom-left. */
    corners: [toWorld(-halfW, -halfH), toWorld(halfW, -halfH), toWorld(halfW, halfH), toWorld(-halfW, halfH)],
    /** Rotated corners of the padded box grown by `strokeHalf`: everything that is drawn. */
    outerCorners: [
      toWorld(-halfW - strokeHalf, -halfH - strokeHalf),
      toWorld(halfW + strokeHalf, -halfH - strokeHalf),
      toWorld(halfW + strokeHalf, halfH + strokeHalf),
      toWorld(-halfW - strokeHalf, halfH + strokeHalf),
    ],
  };
}

const clampFontSize = (s: number) => Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, s));

/**
 * A page as placement sees it: the crop box plus its /Rotate (clockwise degrees, multiple of 90;
 * default 0). The viewer turns user space clockwise by `rotation`, so "top-right" and angles in the
 * dialog are meant as displayed and get mapped back to user space here.
 */
export type WatermarkPage = PdfRect & { rotation?: number };

/** Into (-180, 180]. */
const normAngle = (deg: number) => {
  const r = ((deg % 360) + 360) % 360;
  return r > 180 ? r - 360 : r;
};
const quarterTurns = (page: WatermarkPage) => Math.round((((page.rotation ?? 0) % 360) + 360) % 360 / 90) % 4;

/** The on-screen CCW angle of a copy stored at `rotation` on a page with /Rotate `pageRotation`. */
export function displayedRotation(rotation: number, pageRotation: number): number {
  return normAngle(rotation - pageRotation);
}

/** User-space vector → displayed vector (turn clockwise by the page rotation). */
function toDisplay(q: number, x: number, y: number): [number, number] {
  switch (q) {
    case 1:
      return [y, -x];
    case 2:
      return [-x, -y];
    case 3:
      return [-y, x];
    default:
      return [x, y];
  }
}

/** Displayed vector → user-space vector. */
const fromDisplay = (q: number, x: number, y: number) => toDisplay((4 - q) % 4, x, y);

/** Fills in auto values and the position for one page. `keepCentre` keeps the copy where it is. */
function place(
  rawBase: Omit<WatermarkAnnotation, 'cx' | 'cy' | 'fontSize' | 'rotation' | 'autoRotation' | 'autoSize'>,
  look: WatermarkLook,
  page: WatermarkPage,
  keepCentre: { cx: number; cy: number } | null,
): WatermarkAnnotation {
  const base = { ...rawBase, autoRotation: look.rotation === null, autoSize: look.fontSize === null };
  const q = quarterTurns(page);
  const pageRotation = q * 90;
  const [dw, dh] = q % 2 === 0 ? [page.width, page.height] : [page.height, page.width];
  const centre = { cx: page.x + page.width / 2, cy: page.y + page.height / 2 };
  if (look.style === 'diagonal') {
    const autoAngle = (Math.atan2(dh, dw) * 180) / Math.PI;
    const shown = look.rotation ?? autoAngle;
    const lines = splitLines(look.text);
    const w1 = blockWidth(lines, 1);
    let auto: number;
    if (look.rotation === null || Math.abs(shown - autoAngle) < 1e-9) {
      // Span 80% of the diagonal, but keep the block's height within half the short side.
      const widthCap = w1 > 0 ? (DIAGONAL_FILL * Math.hypot(dw, dh)) / w1 : MAX_FONT_SIZE;
      const heightCap = (DIAGONAL_HEIGHT_SHARE * Math.min(dw, dh)) / (lines.length * LINE_HEIGHT);
      auto = Math.min(widthCap, heightCap);
    } else {
      // Any other angle: the largest size whose rotated padded block fits 90% of the displayed page.
      const bw = w1 + 2 * DIAGONAL_PAD;
      const bh = lines.length * LINE_HEIGHT + 2 * DIAGONAL_PAD;
      const c = Math.abs(Math.cos(toRad(shown)));
      const sn = Math.abs(Math.sin(toRad(shown)));
      auto = Math.min((PAGE_FIT * dw) / (c * bw + sn * bh), (PAGE_FIT * dh) / (sn * bw + c * bh));
    }
    const fontSize = look.fontSize ?? clampFontSize(Number.isFinite(auto) ? Math.min(MAX_FONT_SIZE, auto) : MAX_FONT_SIZE);
    return {
      ...base,
      ...(keepCentre ?? centre),
      fontSize,
      rotation: normAngle(shown + pageRotation),
    };
  }
  const rotation = normAngle((look.rotation ?? STAMP_DEFAULTS.rotation) + pageRotation);
  const fontSize = look.fontSize ?? STAMP_DEFAULTS.fontSize;
  if (keepCentre) return { ...base, ...keepCentre, fontSize, rotation };
  // Measure at the origin, then shift so the drawn box's (border included) displayed top-right
  // sits at the inset from the displayed page's top-right.
  const { outerCorners } = layout({ ...base, cx: 0, cy: 0, fontSize, rotation });
  const shown = outerCorners.map((c) => toDisplay(q, c.x, c.y));
  const hx = Math.max(...shown.map(([x]) => x));
  const hy = Math.max(...shown.map(([, y]) => y));
  const [ux, uy] = fromDisplay(q, dw / 2 - STAMP_INSET_PT - hx, dh / 2 - STAMP_INSET_PT - hy);
  return { ...base, cx: centre.cx + ux, cy: centre.cy + uy, fontSize, rotation };
}

function lookFields(look: WatermarkLook) {
  return {
    style: look.style,
    text: look.text,
    color: look.color,
    opacity: look.opacity,
  };
}

/** Builds the annotation for one page from the dialog's look; resolves auto values for that page. */
export function createWatermark(
  look: WatermarkLook,
  page: number,
  bounds: WatermarkPage,
  ids: { id: string; groupId: string },
): WatermarkAnnotation {
  const base = {
    id: ids.id,
    tool: 'watermark' as const,
    page,
    schemaVersion: SCHEMA,
    createdAt: Date.now(),
    groupId: ids.groupId,
    ...lookFields(look),
  };
  return place(base, look, bounds, null);
}

/** Half a point: closer than this to the page centre, a diagonal counts as not dragged. */
const MOVED_PT = 0.5;

/**
 * Same, keeping the existing copy's id and, when it was dragged, its position: a stamp always
 * stays put; a diagonal stays put if it was moved off the page centre.
 */
export function restyleWatermark(a: WatermarkAnnotation, look: WatermarkLook, bounds: WatermarkPage): WatermarkAnnotation {
  const base = {
    id: a.id,
    tool: 'watermark' as const,
    page: a.page,
    schemaVersion: SCHEMA,
    createdAt: a.createdAt,
    groupId: a.groupId,
    ...lookFields(look),
  };
  const sameStyle = look.style === a.style;
  const moved =
    a.style === 'stamp' ||
    Math.hypot(a.cx - (bounds.x + bounds.width / 2), a.cy - (bounds.y + bounds.height / 2)) > MOVED_PT;
  return place(base, look, bounds, sameStyle && moved ? { cx: a.cx, cy: a.cy } : null);
}

export const watermarkTool: EditorTool<WatermarkAnnotation> = {
  meta: {
    id: 'watermark',
    label: 'Watermark / Stamp',
    icon: 'stamp',
    inToolbar: false,
    description: 'Diagonal watermark or bordered stamp text, flattened into the page on export.',
  },

  // Created by the watermark dialog, not by pointer input.
  activate() {
    return {};
  },

  render(g, a) {
    const L = layout(a);
    const ascent = (FONT_ASCENT[FONT] * a.fontSize) / 1000;
    g.save();
    g.translate(a.cx, a.cy);
    g.rotate(L.rad);
    g.globalAlpha = a.opacity;
    g.fillStyle = cssColor(a.color);
    g.font = `bold ${a.fontSize}px ${FONT_CSS[FONT]}`;
    g.textBaseline = 'alphabetic';
    L.lines.forEach((line, i) => {
      const tl = L.lineTopLeft(i);
      g.save();
      // y-up space: flip locally so glyphs are upright; the engine puts the baseline at ascent below the top.
      g.translate(tl.x, tl.y - ascent);
      g.scale(1, -1);
      // Glyph by glyph with the PDF metrics, so spacing matches the export exactly.
      let x = 0;
      for (const ch of line) {
        g.fillText(ch, x, 0);
        x += charWidth(ch, FONT, a.fontSize, true);
      }
      g.restore();
    });
    if (a.style === 'stamp') {
      g.strokeStyle = cssColor(a.color);
      g.lineWidth = STAMP_BORDER * a.fontSize;
      g.lineJoin = 'miter';
      g.strokeRect(-L.halfW, -L.halfH, 2 * L.halfW, 2 * L.halfH);
    }
    g.restore();
  },

  hitTest(a, p, tol) {
    const L = layout(a);
    const dx = p.x - a.cx;
    const dy = p.y - a.cy;
    // Inverse rotation into the local frame.
    const lx = L.cos * dx + L.sin * dy;
    const ly = -L.sin * dx + L.cos * dy;
    return Math.abs(lx) <= L.halfW + tol && Math.abs(ly) <= L.halfH + tol;
  },

  bounds(a) {
    const { outerCorners } = layout(a);
    const xs = outerCorners.map((c) => c.x);
    const ys = outerCorners.map((c) => c.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
  },

  outline(a, pad) {
    const L = layout(a);
    const x = L.halfW + L.strokeHalf + pad;
    const y = L.halfH + L.strokeHalf + pad;
    return [L.toWorld(-x, -y), L.toWorld(x, -y), L.toWorld(x, y), L.toWorld(-x, y)];
  },

  translate(a, dx, dy) {
    return { ...a, cx: a.cx + dx, cy: a.cy + dy };
  },

  serialize(a) {
    return { ...a, color: [...a.color] };
  },

  deserialize(json) {
    expectSchema(json, SCHEMA);
    const style = json.style;
    if (style !== 'diagonal' && style !== 'stamp') throw new Error('"style" must be diagonal or stamp');
    const opacity = expectNumber(json, 'opacity');
    if (opacity < 0 || opacity > 1) throw new Error('"opacity" must be within 0..1');
    // Same ranges the export validator enforces, so a bad draft fails here and not at export.
    const fontSize = expectNumber(json, 'fontSize');
    if (fontSize < MIN_FONT_SIZE || fontSize > MAX_FONT_SIZE) {
      throw new Error(`"fontSize" must be within ${MIN_FONT_SIZE}..${MAX_FONT_SIZE}`);
    }
    const rotation = expectNumber(json, 'rotation');
    if (Math.abs(rotation) > 360) throw new Error('"rotation" must be within ±360');
    return {
      ...baseOf(json),
      tool: 'watermark',
      groupId: expectString(json, 'groupId'),
      style,
      text: expectString(json, 'text'),
      cx: expectNumber(json, 'cx'),
      cy: expectNumber(json, 'cy'),
      fontSize,
      rotation,
      color: expectRgb(json, 'color'),
      opacity,
      // Absent in drafts saved before these existed: treat the stored values as manual.
      autoRotation: json.autoRotation === true,
      autoSize: json.autoSize === true,
    };
  },

  compileToPrimitives(a) {
    const L = layout(a);
    const out: DrawPrimitive[] = L.lines.map((line, i) => {
      const tl = L.lineTopLeft(i);
      const anchor = L.toWorld(tl.x, tl.y);
      return {
        kind: 'text',
        page: a.page,
        x: anchor.x,
        y: anchor.y,
        // +1 so the engine's greedy wrapper never breaks the line.
        width: L.widths[i]! + 1,
        text: line,
        fontFamily: FONT,
        fontSize: a.fontSize,
        colorRgb: a.color,
        lineHeight: LINE_HEIGHT,
        bold: true,
        rotation: a.rotation,
        opacity: a.opacity,
      };
    });
    if (a.style === 'stamp') {
      out.push({
        kind: 'path',
        page: a.page,
        points: L.corners.map((c) => [c.x, c.y] as const),
        strokeRgba: [...a.color, a.opacity],
        strokeWidth: STAMP_BORDER * a.fontSize,
        lineJoin: 'miter',
        closed: true,
      });
    }
    return out;
  },
};
