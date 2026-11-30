import { smoothStroke, type Point } from '../../canvas/smoothing';
import type { Rgb } from '../primitives';
import type { AnnotationBase, EditorTool } from '../types';
import { baseOf, cssColor, expectNumber, expectRgb, expectSchema } from './shared';

export interface InkAnnotation extends AnnotationBase {
  tool: 'ink';
  points: Point[];
  color: Rgb;
  width: number;
  opacity: number;
}

const SCHEMA = 1;
/** Ignore pointer jitter below this distance (pt) while drawing. */
const MIN_STEP_PT = 0.5;

export const inkTool: EditorTool<InkAnnotation> = {
  meta: { id: 'ink', label: 'Pen', icon: 'pen', shortcut: 'p', cursor: 'crosshair' },

  activate(ctx) {
    let stroke: { page: number; id: string; createdAt: number; points: Point[] } | null = null;

    const build = (points: Point[]): InkAnnotation => ({
      id: stroke!.id,
      tool: 'ink',
      page: stroke!.page,
      schemaVersion: SCHEMA,
      createdAt: stroke!.createdAt,
      points,
      color: ctx.style.color,
      width: ctx.style.strokeWidth,
      opacity: ctx.style.opacity,
    });

    return {
      onPointerDown(e) {
        stroke = { page: e.page, id: ctx.newId(), createdAt: Date.now(), points: [[e.point.x, e.point.y]] };
        ctx.setPreview(build(stroke.points));
      },
      onPointerMove(e) {
        if (!stroke || e.page !== stroke.page) return;
        const last = stroke.points[stroke.points.length - 1]!;
        if (Math.hypot(e.point.x - last[0], e.point.y - last[1]) < MIN_STEP_PT) return;
        stroke.points.push([e.point.x, e.point.y]);
        ctx.setPreview(build(stroke.points));
      },
      onPointerUp() {
        if (!stroke) return;
        const annotation = build(smoothStroke(stroke.points));
        ctx.setPreview(null);
        ctx.commit(annotation);
        stroke = null;
      },
      onCancel() {
        stroke = null;
        ctx.setPreview(null);
      },
    };
  },

  render(g, a) {
    const [first, ...rest] = a.points;
    if (!first) return;
    g.save();
    g.strokeStyle = cssColor(a.color, a.opacity);
    g.fillStyle = cssColor(a.color, a.opacity);
    g.lineWidth = a.width;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    if (rest.length === 0) {
      g.beginPath();
      g.arc(first[0], first[1], a.width / 2, 0, Math.PI * 2);
      g.fill();
    } else {
      g.beginPath();
      g.moveTo(first[0], first[1]);
      for (const [x, y] of rest) g.lineTo(x, y);
      g.stroke();
    }
    g.restore();
  },

  hitTest(a, p, tol) {
    const reach = a.width / 2 + tol;
    if (a.points.length === 1) {
      const only = a.points[0]!;
      return Math.hypot(p.x - only[0], p.y - only[1]) <= reach;
    }
    for (let i = 1; i < a.points.length; i++) {
      if (distanceToSegment(p.x, p.y, a.points[i - 1]!, a.points[i]!) <= reach) return true;
    }
    return false;
  },

  bounds(a) {
    const xs = a.points.map((p) => p[0]);
    const ys = a.points.map((p) => p[1]);
    const pad = a.width / 2;
    const x = Math.min(...xs) - pad;
    const y = Math.min(...ys) - pad;
    return { x, y, width: Math.max(...xs) + pad - x, height: Math.max(...ys) + pad - y };
  },

  translate(a, dx, dy) {
    return { ...a, points: a.points.map(([x, y]) => [x + dx, y + dy] as Point) };
  },

  serialize(a) {
    return { ...a, points: a.points.map(([x, y]) => [x, y]) };
  },

  deserialize(json) {
    expectSchema(json, SCHEMA);
    const points = json.points;
    if (
      !Array.isArray(points) ||
      points.length === 0 ||
      !points.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === 'number'))
    ) {
      throw new Error('"points" must be a non-empty array of [x, y]');
    }
    return {
      ...baseOf(json),
      tool: 'ink',
      points: points.map(([x, y]) => [x, y] as Point),
      color: expectRgb(json, 'color'),
      width: expectNumber(json, 'width'),
      opacity: expectNumber(json, 'opacity'),
    };
  },

  compileToPrimitives(a) {
    return [
      {
        kind: 'path',
        page: a.page,
        points: a.points,
        strokeRgba: [...a.color, a.opacity],
        strokeWidth: a.width,
        lineCap: 'round',
      },
    ];
  },
};

function distanceToSegment(px: number, py: number, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / lengthSq));
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}
