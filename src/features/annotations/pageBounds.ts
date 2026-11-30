import type { PdfRect } from '../../canvas/coords';
import type { PageInfo } from '../../ipc/types';

/** A page's crop box as a rect: what tools get from `ctx.pageBounds`. */
export function pageBounds(page: Pick<PageInfo, 'cropBox'>): PdfRect {
  const [x0, y0, x1, y1] = page.cropBox;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Same, looked up by 1-based page number. */
export function pageBoundsOf(pages: readonly PageInfo[], number: number): PdfRect {
  const page = pages.find((p) => p.number === number);
  if (!page) throw new Error(`No page ${number}`);
  return pageBounds(page);
}

/** Id for a new annotation (or annotation group). */
export const newAnnotationId = (): string => crypto.randomUUID();
