import type { PdfRect } from '../../canvas/coords';
import type { Rgb } from '../primitives';
import type { AnnotationBase, EditorTool } from '../types';
import { baseOf, cssColor, dragRectSession, expectRect, expectRgb, expectSchema, rectContains, unionRects } from './shared';

export interface HighlightAnnotation extends AnnotationBase {
  tool: 'highlight';
  /** Several rects allow multi-line highlights from a text selection. */
  rects: PdfRect[];
  color: Rgb;
}

const SCHEMA = 1;
const ALPHA = 0.35;
const MIN_SIZE_PT = 2;

export const highlightTool: EditorTool<HighlightAnnotation> = {
  meta: { id: 'highlight', label: 'Highlight', icon: 'highlighter', shortcut: 'h', cursor: 'crosshair' },

  activate(ctx) {
    return dragRectSession(ctx, (page, rect, isFinal) => {
      if (isFinal && (rect.width < MIN_SIZE_PT || rect.height < MIN_SIZE_PT)) return null;
      const annotation: HighlightAnnotation = {
        id: ctx.newId(),
        tool: 'highlight',
        page,
        schemaVersion: SCHEMA,
        createdAt: Date.now(),
        rects: [rect],
        color: ctx.style.color,
      };
      return annotation;
    });
  },

  render(g, a) {
    g.save();
    // Same look as the exported /Multiply ExtGState.
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = cssColor(a.color, ALPHA);
    for (const r of a.rects) g.fillRect(r.x, r.y, r.width, r.height);
    g.restore();
  },

  hitTest(a, p, tol) {
    return a.rects.some((r) => rectContains(r, p, tol));
  },

  bounds(a) {
    return unionRects(a.rects);
  },

  translate(a, dx, dy) {
    return { ...a, rects: a.rects.map((r) => ({ ...r, x: r.x + dx, y: r.y + dy })) };
  },

  serialize(a) {
    return { ...a, rects: a.rects.map((r) => ({ ...r })) };
  },

  deserialize(json) {
    expectSchema(json, SCHEMA);
    const rects = json.rects;
    if (!Array.isArray(rects) || rects.length === 0) throw new Error('"rects" must be a non-empty array');
    return {
      ...baseOf(json),
      tool: 'highlight',
      rects: rects.map((r, i) => expectRect(r, `rects[${i}]`)),
      color: expectRgb(json, 'color'),
    };
  },

  compileToPrimitives(a) {
    return a.rects.map((r) => ({
      kind: 'rect',
      page: a.page,
      ...r,
      fillRgba: [...a.color, ALPHA],
      blendMode: 'multiply',
    }));
  },
};
