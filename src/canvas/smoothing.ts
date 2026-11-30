/** Ink smoothing, in PDF points. Runs once on pointer-up, not per frame. */

export type Point = readonly [x: number, y: number];

/** Drops points closer than `minDistance` to the last kept point (always keeps the last point). */
export function simplifyRadial(points: readonly Point[], minDistance: number): Point[] {
  if (points.length <= 2) return [...points];
  const minSq = minDistance * minDistance;
  const first = points[0]!;
  const out: Point[] = [first];
  let last = first;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!;
    const dx = p[0] - last[0];
    const dy = p[1] - last[1];
    if (dx * dx + dy * dy >= minSq) {
      out.push(p);
      last = p;
    }
  }
  out.push(points[points.length - 1]!);
  return out;
}

/** Uniform Catmull-Rom spline through all points, sampled `samples` times per segment. */
export function catmullRom(points: readonly Point[], samples = 4): Point[] {
  if (points.length < 3) return [...points];
  const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))]!;
  const out: Point[] = [points[0]!];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    for (let s = 1; s <= samples; s++) {
      const t = s / samples;
      const t2 = t * t;
      const t3 = t2 * t;
      const coord = (k: 0 | 1) =>
        0.5 *
        (2 * p1[k] +
          (-p0[k] + p2[k]) * t +
          (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 +
          (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3);
      out.push([coord(0), coord(1)]);
    }
  }
  return out;
}

/** Pipeline used by the ink tool: thin noisy input, smooth, then thin the dense output. */
export function smoothStroke(raw: readonly Point[]): Point[] {
  return simplifyRadial(catmullRom(simplifyRadial(raw, 1.5), 4), 0.75);
}
