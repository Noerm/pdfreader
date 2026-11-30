import { describe, expect, it } from 'vitest';

import { validatePrimitive, type PathPrimitive } from './primitives';

const path: PathPrimitive = {
  kind: 'path',
  page: 1,
  points: [
    [1, 2],
    [3, 4],
  ],
  strokeRgba: [0, 0, 0, 1],
  strokeWidth: 2,
};

describe('validatePrimitive: path lineJoin', () => {
  it('accepts no lineJoin and the three PDF joins', () => {
    expect(validatePrimitive(path, 1)).toBeNull();
    for (const lineJoin of ['miter', 'round', 'bevel'] as const) {
      expect(validatePrimitive({ ...path, lineJoin }, 1)).toBeNull();
    }
  });

  it('rejects anything else', () => {
    const bad = { ...path, lineJoin: 'pointy' } as unknown as PathPrimitive;
    expect(validatePrimitive(bad, 1)).toMatch(/lineJoin/);
  });
});
