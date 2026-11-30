import type { PdfRect } from '../../canvas/coords';
import type { Rgb } from '../primitives';
import type { AnnotationBase, EditorTool } from '../types';
import { baseOf, cssColor, dragRectSession, expectNumber, expectRect, expectSchema, rectContains } from './shared';

export interface RectangleAnnotation extends AnnotationBase {
  tool: 'rectangle';
  rect: PdfRect;
  strokeColor: Rgb | null;
  fillColor: Rgb | null;
  strokeWidth: number;
}

const SCHEMA = 1;
const MIN_SIZE_PT = 2;

function optionalRgb(v: unknown, key: string): Rgb | null {
  if (v === null || v === undefined) return null;
  if (!Array.isArray(v) || v.length !== 3 || !v.every((c) => typeof c === 'number' && c >= 0 && c <= 1)) {
    throw new Error(`"${key}" must be null or [r, g, b] in 0..1`);
  }
  return [v[0], v[1], v[2]];
}

export const rectangleTool: EditorTool<RectangleAnnotation> = {
  meta: {
    id: 'rectangle',
    label: 'Rectangle / Cover',
    icon: 'square',
    shortcut: 'r',
    cursor: 'crosshair',
    // Product-critical wording: this is NOT redaction.
    description:
      'Draws a rectangle. A filled box only hides content visually; the text underneath can still be selected and extracted. Not a redaction tool.',
  },

  activate(ctx) {
    return dragRectSession(ctx, (page, rect, isFinal) => {
      if (isFinal && (rect.width < MIN_SIZE_PT || rect.height < MIN_SIZE_PT)) return null;
      const filled = ctx.style.fillShapes;
      const annotation: RectangleAnnotation = {
        id: ctx.newId(),
        tool: 'rectangle',
        page,
        schemaVersion: SCHEMA,
        createdAt: Date.now(),
        rect,
        strokeColor: filled ? null : ctx.style.color,
        fillColor: filled ? ctx.style.color : null,
        strokeWidth: ctx.style.strokeWidth,
      };
      return annotation;
    });
  },

  render(g, a) {
    const { x, y, width, height } = a.rect;
    g.save();
    if (a.fillColor) {
      g.fillStyle = cssColor(a.fillColor);
      g.fillRect(x, y, width, height);
    }
    if (a.strokeColor && a.strokeWidth > 0) {
      g.strokeStyle = cssColor(a.strokeColor);
      g.lineWidth = a.strokeWidth;
      g.strokeRect(x, y, width, height);
    }
    g.restore();
  },

  hitTest(a, p, tol) {
    return rectContains(a.rect, p, tol + a.strokeWidth / 2);
  },

  bounds(a) {
    return a.rect;
  },

  translate(a, dx, dy) {
    return { ...a, rect: { ...a.rect, x: a.rect.x + dx, y: a.rect.y + dy } };
  },

  serialize(a) {
    return { ...a, rect: { ...a.rect } };
  },

  deserialize(json) {
    expectSchema(json, SCHEMA);
    const strokeColor = optionalRgb(json.strokeColor, 'strokeColor');
    const fillColor = optionalRgb(json.fillColor, 'fillColor');
    if (!strokeColor && !fillColor) throw new Error('rectangle needs strokeColor and/or fillColor');
    return {
      ...baseOf(json),
      tool: 'rectangle',
      rect: expectRect(json.rect, 'rect'),
      strokeColor,
      fillColor,
      strokeWidth: expectNumber(json, 'strokeWidth'),
    };
  },

  compileToPrimitives(a) {
    const stroke = a.strokeColor && a.strokeWidth > 0 ? a.strokeColor : null;
    return [
      {
        kind: 'rect',
        page: a.page,
        ...a.rect,
        fillRgba: a.fillColor ? [...a.fillColor, 1] : null,
        strokeRgba: stroke ? [...stroke, 1] : null,
        strokeWidth: stroke ? a.strokeWidth : 0,
      },
    ];
  },
};
