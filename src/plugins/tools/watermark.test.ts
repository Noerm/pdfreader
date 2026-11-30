import { describe, expect, it } from 'vitest';

import { apply, createPageTransform } from '../../canvas/coords';
import { measureText } from '../../canvas/standardFonts';
import { validatePrimitive, type PathPrimitive, type TextPrimitive } from '../primitives';
import {
  createWatermark,
  DIAGONAL_DEFAULTS,
  displayedRotation,
  restyleWatermark,
  STAMP_DEFAULTS,
  watermarkTool,
  type WatermarkAnnotation,
  type WatermarkLook,
} from './watermark';

const portrait = { x: 0, y: 0, width: 595, height: 842 };
const landscape = { x: 0, y: 0, width: 842, height: 595 };
const ids = { id: 'w1', groupId: 'g1' };

const diagonalLook: WatermarkLook = {
  style: 'diagonal',
  text: 'FOR BANK USE ONLY',
  ...DIAGONAL_DEFAULTS,
  rotation: null,
  fontSize: null,
};
const stampLook: WatermarkLook = {
  style: 'stamp',
  text: 'HRMS',
  ...STAMP_DEFAULTS,
  rotation: null,
  fontSize: null,
};

function stamp(rotation: number, text = 'HRMS'): WatermarkAnnotation {
  return {
    ...createWatermark({ ...stampLook, text, rotation, fontSize: 20 }, 1, portrait, ids),
    cx: 300,
    cy: 400,
  };
}

describe('watermark geometry', () => {
  it('diagonal defaults differ per page size', () => {
    const p = createWatermark(diagonalLook, 1, portrait, ids);
    const l = createWatermark(diagonalLook, 1, landscape, ids);
    expect(Math.abs(p.rotation - 54.75)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(l.rotation - 35.25)).toBeLessThanOrEqual(0.01);
    // fontSize depends only on the diagonal's length, which portrait and landscape share;
    // a page with a different diagonal gets a different size.
    expect(p.fontSize).toBeCloseTo(l.fontSize, 9);
    const letter = createWatermark(diagonalLook, 1, { x: 0, y: 0, width: 612, height: 792 }, ids);
    expect(letter.fontSize).not.toBeCloseTo(p.fontSize, 3);
    expect(p.fontSize).toBeLessThanOrEqual(500);
    expect(l.fontSize).toBeLessThanOrEqual(500);
  });

  it('centres on offset crop box', () => {
    const a = createWatermark(diagonalLook, 1, { x: 100, y: 50, width: 400, height: 600 }, ids);
    expect(a.cx).toBe(300);
    expect(a.cy).toBe(350);
  });

  it('stamp sits inside top-right inset', () => {
    const bounds = { x: 20, y: 30, width: 595, height: 842 };
    const right = bounds.x + bounds.width - 36;
    const top = bounds.y + bounds.height - 36;
    const a = createWatermark(stampLook, 1, bounds, ids);
    const b = watermarkTool.bounds(a);
    expect(b.x + b.width).toBeLessThanOrEqual(right + 0.01);
    expect(b.y + b.height).toBeLessThanOrEqual(top + 0.01);
    expect(b.x).toBeGreaterThan(bounds.x);
    expect(b.y).toBeGreaterThan(bounds.y);
    // The drawn border (path corners grown by half the stroke) stays inside the inset too.
    const border = watermarkTool.compileToPrimitives(a).find((p): p is PathPrimitive => p.kind === 'path')!;
    const half = border.strokeWidth / 2;
    expect(half).toBeCloseTo(0.04 * a.fontSize, 9);
    expect(Math.max(...border.points.map(([x]) => x)) + half).toBeLessThanOrEqual(right + 0.01);
    expect(Math.max(...border.points.map(([, y]) => y)) + half).toBeLessThanOrEqual(top + 0.01);
  });

  it('stamp bounds include half the border stroke', () => {
    const a = stamp(0);
    const w = measureText('HRMS', 'helvetica', 20, 0, true);
    const b = watermarkTool.bounds(a);
    const halfW = w / 2 + 0.4 * 20 + 0.04 * 20;
    const halfH = 12 + 0.4 * 20 + 0.04 * 20;
    expect(b.x).toBeCloseTo(300 - halfW, 9);
    expect(b.width).toBeCloseTo(2 * halfW, 9);
    expect(b.y).toBeCloseTo(400 - halfH, 9);
    expect(b.height).toBeCloseTo(2 * halfH, 9);
  });

  it('diagonal auto fontSize keeps short text within the page height', () => {
    const a = createWatermark({ ...diagonalLook, text: 'X' }, 1, portrait, ids);
    expect(1 * 1.2 * a.fontSize).toBeLessThanOrEqual(0.5 * 595 + 0.01);
    const two = createWatermark({ ...diagonalLook, text: 'X\nY' }, 1, portrait, ids);
    expect(2 * 1.2 * two.fontSize).toBeLessThanOrEqual(0.5 * 595 + 0.01);
  });

  it('auto size with a manual angle keeps the rotated block on the page', () => {
    for (const rotation of [0, 15, -30, 90]) {
      const a = createWatermark({ ...diagonalLook, rotation }, 1, portrait, ids);
      const b = watermarkTool.bounds(a);
      expect(b.width).toBeLessThanOrEqual(0.9 * 595 + 0.01);
      expect(b.height).toBeLessThanOrEqual(0.9 * 842 + 0.01);
      // Largest size that fits: one of the two limits is reached.
      expect(Math.max(b.width / (0.9 * 595), b.height / (0.9 * 842))).toBeCloseTo(1, 6);
    }
    // Displayed size on a /Rotate 90 page: the 842 pt side runs across the screen.
    const r = createWatermark({ ...diagonalLook, rotation: 0 }, 1, { ...portrait, rotation: 90 }, ids);
    const rb = watermarkTool.bounds(r);
    expect(rb.height).toBeLessThanOrEqual(0.9 * 842 + 0.01);
    expect(rb.height).toBeGreaterThan(0.9 * 595);
  });

  it('empty text gives finite geometry', () => {
    const a = createWatermark({ ...diagonalLook, text: '' }, 1, portrait, ids);
    expect(Number.isFinite(a.fontSize)).toBe(true);
    expect(a.fontSize).toBeGreaterThanOrEqual(1);
    expect(a.fontSize).toBeLessThanOrEqual(500);
    expect(a.fontSize).toBeCloseTo((0.5 * 595) / 1.2, 9);
    const b = watermarkTool.bounds(a);
    expect([b.x, b.y, b.width, b.height].every(Number.isFinite)).toBe(true);
  });
});

describe('rotated pages (/Rotate)', () => {
  const crop = [0, 0, 595, 842] as const;
  const page = (rotation: number) => ({ x: 0, y: 0, width: 595, height: 842, rotation });
  /** On-screen CCW angle (degrees) of the annotation's text direction, and the screen transform. */
  function onScreen(a: WatermarkAnnotation, rotation: number) {
    const t = createPageTransform({ viewBox: crop, rotation }, 1);
    const [x0, y0] = apply(t.pdfToCss, a.cx, a.cy);
    const rad = (a.rotation * Math.PI) / 180;
    const [x1, y1] = apply(t.pdfToCss, a.cx + Math.cos(rad), a.cy + Math.sin(rad));
    // CSS y points down; flip to get a CCW angle.
    return { angle: (Math.atan2(-(y1 - y0), x1 - x0) * 180) / Math.PI, t };
  }

  for (const R of [0, 90, 180, 270]) {
    it(`diagonal runs corner to corner as displayed at /Rotate ${R}`, () => {
      const [dw, dh] = R % 180 === 0 ? [595, 842] : [842, 595];
      const a = createWatermark(diagonalLook, 1, page(R), ids);
      expect(onScreen(a, R).angle).toBeCloseTo((Math.atan(dh / dw) * 180) / Math.PI, 6);
      expect(Math.abs(a.rotation)).toBeLessThanOrEqual(180);
    });

    it(`stamp sits at the displayed top-right inset at /Rotate ${R}`, () => {
      const a = createWatermark(stampLook, 1, page(R), ids);
      const { angle, t } = onScreen(a, R);
      expect(angle).toBeCloseTo(-8, 6);
      const b = watermarkTool.bounds(a);
      const css = [
        [b.x, b.y],
        [b.x + b.width, b.y],
        [b.x, b.y + b.height],
        [b.x + b.width, b.y + b.height],
      ].map(([x, y]) => apply(t.pdfToCss, x!, y!));
      expect(Math.max(...css.map(([x]) => x))).toBeCloseTo(t.cssWidth - 36, 6);
      expect(Math.min(...css.map(([, y]) => y))).toBeCloseTo(36, 6);
    });

    it(`a manual angle is the on-screen angle at /Rotate ${R}`, () => {
      const a = createWatermark({ ...diagonalLook, rotation: 30 }, 1, page(R), ids);
      expect(onScreen(a, R).angle).toBeCloseTo(30, 6);
      const r = restyleWatermark(a, { ...diagonalLook, rotation: 30 }, page(R));
      expect(r.rotation).toBeCloseTo(a.rotation, 9);
    });
  }

  it('displayedRotation undoes the page rotation', () => {
    expect(displayedRotation(120, 90)).toBeCloseTo(30, 9);
    expect(displayedRotation(-150, 180)).toBeCloseTo(30, 9);
    expect(displayedRotation(-8, 0)).toBe(-8);
  });
});

describe('createWatermark / restyleWatermark', () => {
  it('applies stamp defaults and keeps explicit values', () => {
    const a = createWatermark(stampLook, 3, portrait, ids);
    expect(a).toMatchObject({
      id: 'w1',
      groupId: 'g1',
      page: 3,
      tool: 'watermark',
      fontSize: 28,
      rotation: -8,
    });
    const b = createWatermark({ ...diagonalLook, rotation: 10, fontSize: 60 }, 1, portrait, ids);
    expect(b.rotation).toBe(10);
    expect(b.fontSize).toBe(60);
  });

  it('restyle keeps identity and a dragged stamp position', () => {
    const a = {
      ...createWatermark(stampLook, 2, portrait, ids),
      cx: 123,
      cy: 456,
      createdAt: 42,
    };
    const r = restyleWatermark(a, { ...stampLook, text: 'PAID', opacity: 0.5 }, portrait);
    expect(r).toMatchObject({
      id: 'w1',
      groupId: 'g1',
      page: 2,
      createdAt: 42,
      cx: 123,
      cy: 456,
      text: 'PAID',
    });
    expect(r.opacity).toBe(0.5);
  });

  it('restyle recomputes an undragged diagonal for the page', () => {
    const a = createWatermark(diagonalLook, 1, landscape, ids);
    const r = restyleWatermark({ ...a, rotation: 0, fontSize: 10 }, diagonalLook, landscape);
    expect(r.cx).toBe(421);
    expect(r.cy).toBe(297.5);
    expect(Math.abs(r.rotation - 35.25)).toBeLessThanOrEqual(0.01);
    expect(r.fontSize).toBeCloseTo(a.fontSize, 9);
  });

  it('restyle keeps a dragged diagonal where it is', () => {
    const a = { ...createWatermark(diagonalLook, 1, portrait, ids), cx: 200, cy: 300 };
    const r = restyleWatermark(a, { ...diagonalLook, text: 'COPY' }, portrait);
    expect([r.cx, r.cy]).toEqual([200, 300]);
    // Within half a point of the auto centre counts as not moved.
    const nudged = { ...a, cx: 297.7, cy: 421.2 };
    expect(restyleWatermark(nudged, diagonalLook, portrait)).toMatchObject({ cx: 297.5, cy: 421 });
  });

  it('records which values were auto', () => {
    expect(createWatermark(diagonalLook, 1, portrait, ids)).toMatchObject({ autoRotation: true, autoSize: true });
    expect(createWatermark({ ...diagonalLook, rotation: 10 }, 1, portrait, ids)).toMatchObject({
      autoRotation: false,
      autoSize: true,
    });
    expect(createWatermark({ ...stampLook, fontSize: 40 }, 1, portrait, ids)).toMatchObject({
      autoRotation: true,
      autoSize: false,
    });
    const a = createWatermark(diagonalLook, 1, portrait, ids);
    expect(restyleWatermark(a, { ...diagonalLook, fontSize: 30 }, portrait)).toMatchObject({
      autoRotation: true,
      autoSize: false,
    });
  });
});

describe('watermarkTool', () => {
  it('compile emits rotated text and a stamp border', () => {
    const a = stamp(0);
    const prims = watermarkTool.compileToPrimitives(a);
    expect(prims.map((p) => p.kind)).toEqual(['text', 'path']);
    const w = measureText('HRMS', 'helvetica', 20, 0, true);
    const text = prims[0] as TextPrimitive;
    expect(text.x).toBeCloseTo(300 - w / 2, 6);
    expect(text.y).toBeCloseTo(400 + 12, 6);
    expect(text).toMatchObject({
      rotation: 0,
      opacity: 0.85,
      bold: true,
      fontFamily: 'helvetica',
      lineHeight: 1.2,
    });
    expect(text.width).toBeCloseTo(w + 1, 6);
    const path = prims[1] as PathPrimitive;
    expect(path.closed).toBe(true);
    expect(path.points).toHaveLength(4);
    expect(path.strokeRgba).toEqual([0.8, 0.1, 0.1, 0.85]);
    expect(path.strokeWidth).toBeCloseTo(1.6, 6);
    // Square corners, like the on-screen strokeRect.
    expect(path.lineJoin).toBe('miter');
    for (const p of prims) expect(validatePrimitive(p, 1)).toBeNull();
  });

  it('rotation moves the anchor', () => {
    const w = measureText('HRMS', 'helvetica', 20, 0, true);
    const text = watermarkTool.compileToPrimitives(stamp(90))[0] as TextPrimitive;
    expect(text.x).toBeCloseTo(300 - 12, 6);
    expect(text.y).toBeCloseTo(400 - w / 2, 6);
    expect(text.rotation).toBe(90);
  });

  it('diagonal compiles to text only', () => {
    const prims = watermarkTool.compileToPrimitives(createWatermark(diagonalLook, 1, portrait, ids));
    expect(prims.map((p) => p.kind)).toEqual(['text']);
    for (const p of prims) expect(validatePrimitive(p, 1)).toBeNull();
  });

  it('hitTest follows rotation', () => {
    const a = createWatermark({ ...diagonalLook, rotation: 45, fontSize: 40 }, 1, portrait, ids);
    const W = measureText(a.text, 'helvetica', 40, 0, true);
    const H = 1.2 * 40;
    const c = Math.SQRT1_2;
    // Along the rotated text axis, 40% of the way to the end.
    expect(watermarkTool.hitTest(a, { x: a.cx + 0.4 * W * c, y: a.cy + 0.4 * W * c }, 0)).toBe(true);
    // Corner of the unrotated box: inside the axis-aligned text block, far off the rotated one.
    expect(watermarkTool.hitTest(a, { x: a.cx + W / 2, y: a.cy + H / 2 }, 0)).toBe(false);
  });

  it('outline is the rotated drawn box grown by the pad', () => {
    const a = stamp(90);
    const w = measureText('HRMS', 'helvetica', 20, 0, true);
    const halfW = w / 2 + 0.4 * 20 + 0.04 * 20 + 2;
    const halfH = 12 + 0.4 * 20 + 0.04 * 20 + 2;
    const pts = watermarkTool.outline!(a, 2);
    expect(pts).toHaveLength(4);
    // Rotated 90°: local x runs along world y.
    expect(pts[0]!.x).toBeCloseTo(300 + halfH, 9);
    expect(pts[0]!.y).toBeCloseTo(400 - halfW, 9);
    expect(pts[2]!.x).toBeCloseTo(300 - halfH, 9);
    expect(pts[2]!.y).toBeCloseTo(400 + halfW, 9);
  });

  it('translate shifts the centre', () => {
    const a = stamp(0);
    expect(watermarkTool.translate!(a, 5, -7)).toMatchObject({
      cx: 305,
      cy: 393,
    });
  });

  it('serialize/deserialize round-trips', () => {
    const a = createWatermark(diagonalLook, 1, portrait, ids);
    const json = JSON.parse(JSON.stringify(watermarkTool.serialize(a)));
    expect(watermarkTool.deserialize(json)).toEqual(a);
    expect(() => watermarkTool.deserialize({ ...json, opacity: 2 })).toThrow();
    expect(() => watermarkTool.deserialize({ ...json, style: 'tiled' })).toThrow();
    expect(() => watermarkTool.deserialize({ ...json, groupId: 3 })).toThrow();
    expect(() => watermarkTool.deserialize({ ...json, schemaVersion: 99 })).toThrow();
    expect(() => watermarkTool.deserialize({ ...json, rotation: 400 })).toThrow(/rotation/);
    expect(() => watermarkTool.deserialize({ ...json, rotation: -361 })).toThrow(/rotation/);
    expect(() => watermarkTool.deserialize({ ...json, fontSize: 0 })).toThrow(/fontSize/);
    expect(() => watermarkTool.deserialize({ ...json, fontSize: -10 })).toThrow(/fontSize/);
    expect(() => watermarkTool.deserialize({ ...json, fontSize: 501 })).toThrow(/fontSize/);
    // Drafts saved before the auto flags existed still load, as not-auto.
    const { autoRotation: _r, autoSize: _s, ...old } = json;
    expect(watermarkTool.deserialize(old)).toMatchObject({ autoRotation: false, autoSize: false });
    expect(watermarkTool.deserialize({ ...json, rotation: -360, fontSize: 1 })).toMatchObject({
      rotation: -360,
      fontSize: 1,
    });
  });

  it('multi-line text gives one text primitive per line', () => {
    const a = stamp(0, 'FOR BANK\nUSE ONLY\nHRMS');
    const prims = watermarkTool.compileToPrimitives(a);
    expect(prims.map((p) => p.kind)).toEqual(['text', 'text', 'text', 'path']);
    const texts = prims.filter((p): p is TextPrimitive => p.kind === 'text');
    expect(texts.map((t) => t.text)).toEqual(['FOR BANK', 'USE ONLY', 'HRMS']);
    // H = 3 * 24 = 72; lines step down by 24 from the top.
    expect(texts.map((t) => t.y)).toEqual([436, 412, 388].map((y) => expect.closeTo(y, 6)));
    for (const p of prims) expect(validatePrimitive(p, 1)).toBeNull();
  });

  it('trims each line and drops trailing empty lines, as the engine draws them', () => {
    const plain = stamp(0, 'HRMS');
    const messy = stamp(0, '  HRMS  \n\n');
    const texts = watermarkTool.compileToPrimitives(messy).filter((p): p is TextPrimitive => p.kind === 'text');
    expect(texts.map((t) => t.text)).toEqual(['HRMS']);
    expect(watermarkTool.bounds(messy)).toEqual(watermarkTool.bounds(plain));
    // Interior empty lines stay.
    const gap = watermarkTool.compileToPrimitives(stamp(0, 'A\n\nB')).filter((p) => p.kind === 'text');
    expect(gap).toHaveLength(3);
  });

  it('is launched from its own UI', () => {
    expect(watermarkTool.meta).toMatchObject({
      id: 'watermark',
      icon: 'stamp',
      inToolbar: false,
    });
    expect(watermarkTool.meta.shortcut).toBeUndefined();
  });
});
