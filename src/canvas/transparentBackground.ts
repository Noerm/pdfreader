/**
 * Makes the paper behind a scanned or photographed signature transparent, keeping the ink and its
 * soft edges. Works on RGBA pixels in place; the browser part decodes and re-encodes as PNG.
 */

/** Below this lightness the image has no paper to remove (e.g. a dark photo). */
const MIN_PAPER = 128;
/** Pixels this close to the paper's lightness become fully transparent. */
const PAPER_MARGIN = 14;
/** Pixels this much darker than the paper stay fully opaque; in between fades. */
const INK_DEPTH = 90;

const lightness = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

/**
 * The paper's lightness: the 90th percentile of the (opaque) pixels, since a signature is mostly
 * background. `null` if the image is too dark to have paper.
 */
export function paperLightness(px: Uint8ClampedArray): number | null {
  const histogram = new Uint32Array(256);
  let count = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3]! < 128) continue;
    histogram[Math.round(lightness(px[i]!, px[i + 1]!, px[i + 2]!))]!++;
    count++;
  }
  if (count === 0) return null;
  let seen = 0;
  for (let l = 0; l < 256; l++) {
    seen += histogram[l]!;
    if (seen >= 0.9 * count) return l >= MIN_PAPER ? l : null;
  }
  return null;
}

/**
 * Fades pixels near the paper's lightness to transparent and, for half-transparent ink edges,
 * removes the paper colour mixed into them so they don't leave a light fringe. Returns false
 * (pixels unchanged) if there is no paper to remove.
 */
export function paperToTransparent(px: Uint8ClampedArray): boolean {
  const paper = paperLightness(px);
  if (paper === null) return false;
  const clear = paper - PAPER_MARGIN;
  const solid = Math.max(0, paper - INK_DEPTH);
  for (let i = 0; i < px.length; i += 4) {
    const l = lightness(px[i]!, px[i + 1]!, px[i + 2]!);
    const keep = l >= clear ? 0 : l <= solid ? 1 : (clear - l) / (clear - solid);
    if (keep > 0 && keep < 1) {
      for (let c = 0; c < 3; c++) {
        px[i + c] = Math.max(0, Math.min(255, (px[i + c]! - paper * (1 - keep)) / keep));
      }
    }
    px[i + 3] = Math.round(px[i + 3]! * keep);
  }
  return true;
}

/**
 * The image with its paper made transparent, as base64 PNG, or `null` if it has no paper
 * background to remove.
 */
export async function withTransparentBackground(dataBase64: string, format: 'png' | 'jpeg'): Promise<string | null> {
  const blob = await (await fetch(`data:image/${format};base64,${dataBase64}`)).blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(bitmap, 0, 0);
    const image = g.getImageData(0, 0, canvas.width, canvas.height);
    if (!paperToTransparent(image.data)) return null;
    g.putImageData(image, 0, 0);
    const url = canvas.toDataURL('image/png');
    canvas.width = canvas.height = 0;
    return url.slice(url.indexOf(',') + 1);
  } finally {
    bitmap.close();
  }
}
