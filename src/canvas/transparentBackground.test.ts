import { describe, expect, it } from 'vitest';

import { paperLightness, paperToTransparent } from './transparentBackground';

/** RGBA pixels: `paper` grey for most, plus the given grey levels (ink). */
function image(paper: number, ink: number[], paperCount = 40): Uint8ClampedArray {
  const greys = [...Array<number>(paperCount).fill(paper), ...ink];
  return new Uint8ClampedArray(greys.flatMap((v) => [v, v, v, 255]));
}
const alphaOf = (px: Uint8ClampedArray, i: number) => px[i * 4 + 3];

describe('paperToTransparent', () => {
  it('clears white paper and keeps black ink', () => {
    const px = image(255, [0, 20]);
    expect(paperToTransparent(px)).toBe(true);
    expect(alphaOf(px, 0)).toBe(0); // paper
    expect(alphaOf(px, 40)).toBe(255); // ink
    expect(alphaOf(px, 41)).toBe(255);
    expect(px[40 * 4]).toBe(0); // ink colour unchanged
  });

  it('clears greyish paper from a photo', () => {
    const px = image(205, [40]);
    expect(paperLightness(px)).toBe(205);
    paperToTransparent(px);
    expect(alphaOf(px, 0)).toBe(0);
    expect(alphaOf(px, 40)).toBe(255);
  });

  it('keeps soft ink edges half-transparent, without a light fringe', () => {
    const px = image(255, [200]); // a grey pixel at the edge of a stroke
    paperToTransparent(px);
    const alpha = alphaOf(px, 40)!;
    expect(alpha).toBeGreaterThan(0);
    expect(alpha).toBeLessThan(255);
    // The paper's white is taken out of the edge colour, so it is darker than it looked.
    expect(px[40 * 4]).toBeLessThan(200);
  });

  it('leaves a dark image alone', () => {
    const px = image(60, [10]);
    const before = px.slice();
    expect(paperToTransparent(px)).toBe(false);
    expect(px).toEqual(before);
  });
});
