import { rectFromPoints, type PdfPoint, type PdfRect } from '../../canvas/coords';
import { withTransparentBackground } from '../../canvas/transparentBackground';
import type { ImageFormat } from '../primitives';
import type { AnnotationBase, EditorTool, ToolContext } from '../types';
import { baseOf, expectRect, expectSchema, expectString, rectContains } from './shared';

export interface ImageStampAnnotation extends AnnotationBase {
  tool: 'imageStamp';
  rect: PdfRect;
  dataBase64: string;
  format: ImageFormat;
  /** The picked image, kept while `dataBase64` is a copy with a transparent background. */
  original?: { dataBase64: string; format: ImageFormat };
}

/** Whether the image's paper background has been made transparent. */
export const hasTransparentBackground = (a: ImageStampAnnotation) => a.original !== undefined;

/**
 * `a` with its paper background made transparent (`on`), or back to the picked image. Resolves
 * to `null` if nothing changes, e.g. the image has no light background to remove.
 */
export async function setTransparentBackground(a: ImageStampAnnotation, on: boolean): Promise<ImageStampAnnotation | null> {
  if (on === hasTransparentBackground(a)) return null;
  if (!on) {
    const { original, ...rest } = a;
    return { ...rest, dataBase64: original!.dataBase64, format: original!.format };
  }
  const transparent = await withTransparentBackground(a.dataBase64, a.format);
  if (transparent === null) return null;
  return { ...a, dataBase64: transparent, format: 'png', original: { dataBase64: a.dataBase64, format: a.format } };
}

const SCHEMA = 1;
const MAX_INITIAL_WIDTH_PT = 200;
/** Screen images are ~96 px/in; PDF is 72 pt/in. */
const PT_PER_PX = 72 / 96;
/** A drag smaller than this (either side) is a click. */
const MIN_DRAG_PT = 12;
/** Smallest side a resize can shrink the image to. */
const MIN_SIDE_PT = 8;
/** Inset from the border of a printed box the image is fitted into. */
const BOX_PADDING_PT = 3;

/** The largest rect with the image's proportions that fits in `space`, centred in it. */
export function fitInside(imageWidth: number, imageHeight: number, space: PdfRect): PdfRect {
  const scale = Math.min(space.width / imageWidth, space.height / imageHeight);
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  return { x: space.x + (space.width - width) / 2, y: space.y + (space.height - height) / 2, width, height };
}

/** Corner handles, named by their place in PDF space (y up: "n" is the top edge). */
type Corner = 'nw' | 'ne' | 'sw' | 'se';

/**
 * `rect` with corner `corner` dragged by (dx, dy), keeping its proportions: the opposite corner
 * stays put and the size follows whichever direction was dragged further.
 */
export function resizeKeepingRatio(rect: PdfRect, corner: Corner, dx: number, dy: number): PdfRect {
  const east = corner.endsWith('e');
  const north = corner.startsWith('n');
  const wantedWidth = rect.width + (east ? dx : -dx);
  const wantedHeight = rect.height + (north ? dy : -dy);
  const minScale = MIN_SIDE_PT / Math.min(rect.width, rect.height);
  const scale = Math.max(minScale, Math.max(wantedWidth / rect.width, wantedHeight / rect.height));
  const width = rect.width * scale;
  const height = rect.height * scale;
  return {
    x: east ? rect.x : rect.x + rect.width - width,
    y: north ? rect.y : rect.y + rect.height - height,
    width,
    height,
  };
}

/** Where a picked image goes: into the dragged rect, into a printed box clicked on, or centred on the click. */
function placement(
  ctx: ToolContext,
  page: number,
  start: PdfPoint,
  end: PdfPoint,
  img: { width: number; height: number },
): PdfRect {
  const bounds = ctx.pageBounds(page);
  const dragged = rectFromPoints(start, end);
  if (dragged.width >= MIN_DRAG_PT && dragged.height >= MIN_DRAG_PT) return fitInside(img.width, img.height, dragged);
  const cell = ctx.findBox(page, end)?.cells[0];
  if (cell && cell.height > 2 * BOX_PADDING_PT && cell.width > 2 * BOX_PADDING_PT) {
    const inner = {
      x: cell.x + BOX_PADDING_PT,
      y: cell.y + BOX_PADDING_PT,
      width: cell.width - 2 * BOX_PADDING_PT,
      height: cell.height - 2 * BOX_PADDING_PT,
    };
    return fitInside(img.width, img.height, inner);
  }
  const width = Math.min(MAX_INITIAL_WIDTH_PT, img.width * PT_PER_PX, bounds.width);
  const height = (width * img.height) / img.width;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));
  return {
    x: clamp(end.x - width / 2, bounds.x, bounds.x + bounds.width - width),
    y: clamp(end.y - height / 2, bounds.y, bounds.y + bounds.height - height),
    width,
    height,
  };
}

/** Decoded images by data, shared across renders. Small LRU: signatures repeat, photos don't. */
const imageCache = new Map<string, HTMLImageElement>();
const IMAGE_CACHE_LIMIT = 32;

function cachedImage(a: ImageStampAnnotation, onLoad: () => void): HTMLImageElement | null {
  const hit = imageCache.get(a.dataBase64);
  if (hit) {
    imageCache.delete(a.dataBase64);
    imageCache.set(a.dataBase64, hit);
    return hit.complete ? hit : null;
  }
  const img = new Image();
  img.onload = onLoad;
  img.src = `data:image/${a.format};base64,${a.dataBase64}`;
  imageCache.set(a.dataBase64, img);
  if (imageCache.size > IMAGE_CACHE_LIMIT) {
    const oldest = imageCache.keys().next().value;
    if (oldest !== undefined) imageCache.delete(oldest);
  }
  return null;
}

export const imageStampTool: EditorTool<ImageStampAnnotation> = {
  meta: { id: 'imageStamp', label: 'Signature / Image', icon: 'signature', shortcut: 's', cursor: 'copy' },

  activate(ctx) {
    let picking = false;
    let start: { page: number; point: PdfPoint } | null = null;
    // While dragging out a space, a dashed outline shows it (an image-less stamp draws as one).
    const outline = (page: number, rect: PdfRect): ImageStampAnnotation => ({
      id: 'preview',
      tool: 'imageStamp',
      page,
      schemaVersion: SCHEMA,
      createdAt: 0,
      rect,
      dataBase64: '',
      format: 'png',
    });
    return {
      onPointerDown(e) {
        if (!picking) start = { page: e.page, point: e.point };
      },
      onPointerMove(e) {
        if (!start || e.page !== start.page) return;
        ctx.setPreview(outline(start.page, rectFromPoints(start.point, e.point)));
      },
      onPointerUp(e) {
        if (picking || !start) return;
        const from = start;
        start = null;
        if (e.page !== from.page) {
          ctx.setPreview(null);
          return;
        }
        picking = true;
        void ctx
          .pickImage()
          .then(async (img) => {
            if (!img) return;
            let annotation: ImageStampAnnotation = {
              id: ctx.newId(),
              tool: 'imageStamp',
              page: from.page,
              schemaVersion: SCHEMA,
              createdAt: Date.now(),
              rect: placement(ctx, from.page, from.point, e.point, img),
              dataBase64: img.dataBase64,
              format: img.format,
            };
            if (ctx.style.transparentImages) {
              annotation = (await setTransparentBackground(annotation, true).catch(() => null)) ?? annotation;
            }
            ctx.commit(annotation, { select: true });
          })
          .finally(() => {
            picking = false;
            ctx.setPreview(null);
          });
      },
      onCancel() {
        start = null;
        ctx.setPreview(null);
      },
    };
  },

  render(g, a, view) {
    const { x, y, width, height } = a.rect;
    const img = a.dataBase64 ? cachedImage(a, view.requestRedraw) : null;
    g.save();
    if (img) {
      // Images are y-down; flip into the y-up PDF space.
      g.translate(x, y + height);
      g.scale(1, -1);
      g.drawImage(img, 0, 0, width, height);
    } else {
      g.setLineDash([4, 4]);
      g.lineWidth = 1 / view.scale;
      g.strokeStyle = 'rgba(0, 0, 0, 0.4)';
      g.strokeRect(x, y, width, height);
    }
    g.restore();
  },

  hitTest(a, p, tol) {
    return rectContains(a.rect, p, tol);
  },

  bounds(a) {
    return a.rect;
  },

  translate(a, dx, dy) {
    return { ...a, rect: { ...a.rect, x: a.rect.x + dx, y: a.rect.y + dy } };
  },

  resizeHandles(a) {
    const { x, y, width, height } = a.rect;
    // Cursors assume an upright page; on a rotated one they are still diagonal.
    return [
      { id: 'nw', point: { x, y: y + height }, cursor: 'nwse-resize' },
      { id: 'ne', point: { x: x + width, y: y + height }, cursor: 'nesw-resize' },
      { id: 'sw', point: { x, y }, cursor: 'nesw-resize' },
      { id: 'se', point: { x: x + width, y }, cursor: 'nwse-resize' },
    ];
  },

  resize(a, handleId, dx, dy) {
    return { ...a, rect: resizeKeepingRatio(a.rect, handleId as Corner, dx, dy) };
  },

  serialize(a) {
    return { ...a, rect: { ...a.rect }, ...(a.original ? { original: { ...a.original } } : {}) };
  },

  deserialize(json) {
    expectSchema(json, SCHEMA);
    const format = json.format;
    if (format !== 'png' && format !== 'jpeg') throw new Error('"format" must be png or jpeg');
    const original = json.original as { dataBase64?: unknown; format?: unknown } | undefined;
    if (
      original !== undefined &&
      (typeof original?.dataBase64 !== 'string' || (original.format !== 'png' && original.format !== 'jpeg'))
    ) {
      throw new Error('"original" must be {dataBase64, format}');
    }
    return {
      ...baseOf(json),
      tool: 'imageStamp',
      rect: expectRect(json.rect, 'rect'),
      dataBase64: expectString(json, 'dataBase64'),
      format,
      ...(original ? { original: { dataBase64: original.dataBase64 as string, format: original.format as ImageFormat } } : {}),
    };
  },

  compileToPrimitives(a) {
    return [{ kind: 'image', page: a.page, ...a.rect, dataBase64: a.dataBase64, format: a.format }];
  },
};
