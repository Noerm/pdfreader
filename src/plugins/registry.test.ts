import { describe, expect, it } from 'vitest';

import { createDefaultRegistry, PluginError, splitPrimitives, ToolRegistry, validatePrimitive } from '.';
import { highlightTool, type HighlightAnnotation } from './tools/highlight';
import type { InkAnnotation } from './tools/ink';
import { fitToBox, textBoxTool, type TextBoxAnnotation } from './tools/textBox';
import type { AnnotationBase, ToolContext } from './types';

const base = { schemaVersion: 1, createdAt: 0 };
const highlight: HighlightAnnotation = {
  ...base,
  id: 'a1',
  tool: 'highlight',
  page: 1,
  rects: [{ x: 72, y: 690, width: 120, height: 30 }],
  color: [1, 0.9, 0],
};
const ink: InkAnnotation = {
  ...base,
  id: 'a2',
  tool: 'ink',
  page: 2,
  points: [
    [100, 100],
    [150, 140],
  ],
  color: [0, 0, 1],
  width: 2,
  opacity: 1,
};

describe('ToolRegistry', () => {
  it('registers the built-in tools with unique shortcuts', () => {
    const ids = createDefaultRegistry()
      .list()
      .map((t) => t.meta.id);
    expect(ids).toEqual(['highlight', 'ink', 'textBox', 'rectangle', 'imageStamp', 'watermark']);
    expect(createDefaultRegistry().byShortcut('H')?.meta.id).toBe('highlight');
  });

  it('rejects duplicate ids and shortcuts', () => {
    const registry = new ToolRegistry().register(highlightTool);
    expect(() => registry.register(highlightTool)).toThrow(PluginError);
    expect(() => registry.register({ ...highlightTool, meta: { ...highlightTool.meta, id: 'other' } })).toThrow(
      /shortcut/,
    );
  });

  it('round-trips through JSON and preserves unknown tools', () => {
    const registry = createDefaultRegistry();
    const fromFuture = { id: 'x', tool: 'ocrText', page: 1, schemaVersion: 1, createdAt: 0, words: [] };
    const json = JSON.parse(JSON.stringify([...registry.serializeAll([highlight, ink]), fromFuture]));
    const result = registry.deserializeAll(json);
    expect(result.annotations).toEqual([highlight, ink]);
    expect(result.unknown).toEqual([fromFuture]);
    expect(result.invalid).toEqual([]);
  });

  it('reports invalid annotations instead of throwing', () => {
    const result = createDefaultRegistry().deserializeAll([{ ...highlight, rects: [] }, 42]);
    expect(result.invalid).toHaveLength(2);
  });

  it('compiles to the Rust wire format', () => {
    const prims = createDefaultRegistry().compile([highlight, ink], 2);
    expect(prims).toEqual([
      {
        kind: 'rect',
        page: 1,
        x: 72,
        y: 690,
        width: 120,
        height: 30,
        fillRgba: [1, 0.9, 0, 0.35],
        blendMode: 'multiply',
      },
      {
        kind: 'path',
        page: 2,
        points: ink.points,
        strokeRgba: [0, 0, 1, 1],
        strokeWidth: 2,
        lineCap: 'round',
      },
    ]);
  });

  it('names the faulty plugin when a primitive is invalid', () => {
    expect(() => createDefaultRegistry().compile([ink], 1)).toThrow(/\[ink\].*page 2 out of range/);
  });
});

describe('tool sessions', () => {
  it('highlight drag commits one annotation in PDF space', () => {
    const committed: AnnotationBase[] = [];
    const ctx: ToolContext = {
      style: { color: [1, 1, 0], strokeWidth: 2, fontSize: 12, font: 'helvetica', letterSpacing: 0, bold: false, italic: false, opacity: 1, fillShapes: false, transparentImages: false },
      newId: () => 'id-1',
      pageBounds: () => ({ x: 0, y: 0, width: 612, height: 792 }),
      setPreview: () => {},
      commit: (a) => committed.push(a),
      editText: async () => null,
      pickImage: async () => null,
      findBox: () => null,
    };
    const session = highlightTool.activate(ctx);
    const ev = (x: number, y: number) => ({
      page: 1,
      point: { x, y },
      pressure: 0.5,
      pointerType: 'mouse' as const,
      shiftKey: false,
      altKey: false,
      timeStamp: 0,
    });
    session.onPointerDown?.(ev(100, 700));
    session.onPointerMove?.(ev(150, 680));
    session.onPointerUp?.(ev(700, 650)); // x clamped to page width
    expect(committed).toHaveLength(1);
    expect((committed[0] as HighlightAnnotation).rects[0]).toEqual({ x: 100, y: 650, width: 512, height: 50 });
  });
});

describe('text box resize', () => {
  const box: TextBoxAnnotation = {
    ...base,
    id: 't1',
    tool: 'textBox',
    page: 1,
    x: 100,
    y: 700,
    width: 200,
    text: 'Hello world',
    font: 'courier',
    fontSize: 10,
    lineHeight: 1.2,
    letterSpacing: 0,
    bold: false,
    italic: false,
    color: [0, 0, 0],
  };

  it('puts a handle on each side edge', () => {
    expect(textBoxTool.resizeHandles!(box).map((h) => h.point)).toEqual([
      { x: 100, y: 694 },
      { x: 300, y: 694 },
    ]);
  });

  it('right handle changes width, left handle keeps the right edge fixed', () => {
    expect(textBoxTool.resize!(box, 'right', -50, 0)).toMatchObject({ x: 100, width: 150 });
    expect(textBoxTool.resize!(box, 'left', 30, 0)).toMatchObject({ x: 130, width: 170 });
  });

  it('never shrinks below the minimum width, and re-wraps', () => {
    const narrow = textBoxTool.resize!(box, 'right', -1000, 0);
    expect(narrow.width).toBe(20);
    expect(textBoxTool.bounds(narrow).height).toBeGreaterThan(textBoxTool.bounds(box).height);
    expect(textBoxTool.resize!(box, 'left', 1000, 0)).toMatchObject({ x: 280, width: 20 });
  });
});

describe('text box fit to printed box', () => {
  const style = {
    color: [0, 0, 0] as const,
    strokeWidth: 2,
    fontSize: 11,
    font: 'helvetica' as const,
    letterSpacing: 0,
    bold: false,
    italic: false,
    opacity: 1,
    fillShapes: false,
    transparentImages: false,
  };

  it('puts one letter in each box of a row', () => {
    // 6 boxes, 14pt pitch, 13 x 16pt inside.
    const cells = Array.from({ length: 6 }, (_, i) => ({ x: 100 + i * 14, y: 500, width: 13, height: 16 }));
    const fit = fitToBox({ cells }, style);
    expect(fit.font).toBe('courier');
    expect(fit.fontSize).toBe(12.5);
    expect(fit.width).toBeCloseTo(84, 9);
    const advance = 0.6 * fit.fontSize;
    // Letter i is centred in box i.
    for (let i = 0; i < 6; i++) {
      const left = fit.x + i * (advance + fit.letterSpacing);
      expect(left + advance / 2).toBeCloseTo(cells[i]!.x + 6.5, 9);
    }
    // Capitals are vertically centred.
    const baseline = fit.top! - (629 * fit.fontSize) / 1000;
    expect(baseline + (562 * fit.fontSize) / 2000).toBeCloseTo(508, 9);
  });

  it('insets a single box and shrinks the font only if it does not fit', () => {
    expect(fitToBox({ cells: [{ x: 50, y: 400, width: 200, height: 20 }] }, style)).toMatchObject({
      font: 'helvetica',
      fontSize: 11,
      x: 52,
      width: 196,
    });
    expect(fitToBox({ cells: [{ x: 50, y: 400, width: 200, height: 9 }] }, style).fontSize).toBe(7.5);
    // Tall box: text starts at the top instead of the middle.
    expect(fitToBox({ cells: [{ x: 50, y: 400, width: 200, height: 80 }] }, style).top).toBe(478);
  });

  it('uses only the width when the box height is unknown', () => {
    const fit = fitToBox({ cells: [{ x: 50, y: 400, width: 200, height: 0 }] }, style);
    expect(fit).toMatchObject({ x: 52, width: 196, fontSize: 11 });
    expect(fit.top).toBeUndefined();
  });
});

describe('validatePrimitive text', () => {
  const text = {
    kind: 'text' as const,
    page: 1,
    x: 72,
    y: 700,
    width: 200,
    text: 'DRAFT',
    fontSize: 48,
    colorRgb: [0.5, 0.5, 0.5] as const,
  };

  it('checks rotation within ±360', () => {
    expect(validatePrimitive({ ...text, rotation: 400 }, 1)).toBe('rotation must be within ±360');
    expect(validatePrimitive({ ...text, rotation: NaN }, 1)).toBe('rotation must be within ±360');
  });

  it('checks opacity within 0..1', () => {
    expect(validatePrimitive({ ...text, opacity: 1.5 }, 1)).toBe('opacity must be within 0..1');
  });

  it('accepts valid rotation and opacity, and undefined defaults', () => {
    expect(validatePrimitive({ ...text, rotation: -55, opacity: 0.2 }, 1)).toBeNull();
    expect(validatePrimitive(text, 1)).toBeNull();
  });
});

describe('splitPrimitives', () => {
  it('separates page ops from drawing primitives', () => {
    const { primitives, pageOps } = splitPrimitives([
      { kind: 'pageOp', op: { op: 'delete', page: 3 } },
      { kind: 'rect', page: 1, x: 0, y: 0, width: 1, height: 1, fillRgba: [0, 0, 0, 1] },
    ]);
    expect(primitives).toHaveLength(1);
    expect(pageOps).toEqual([{ op: 'delete', page: 3 }]);
  });
});
