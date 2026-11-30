import type { PdfRect } from '../../canvas/coords';
import type { ImageFormat } from '../primitives';
import type { AnnotationBase, EditorTool } from '../types';
import { baseOf, expectRect, expectSchema, expectString, rectContains } from './shared';

export interface ImageStampAnnotation extends AnnotationBase {
  tool: 'imageStamp';
  rect: PdfRect;
  dataBase64: string;
  format: ImageFormat;
}

const SCHEMA = 1;
const MAX_INITIAL_WIDTH_PT = 200;
/** Screen images are ~96 px/in; PDF is 72 pt/in. */
const PT_PER_PX = 72 / 96;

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
    return {
      onPointerUp(e) {
        if (picking) return;
        picking = true;
        void ctx
          .pickImage()
          .then((img) => {
            if (!img) return;
            const bounds = ctx.pageBounds(e.page);
            const width = Math.min(MAX_INITIAL_WIDTH_PT, img.width * PT_PER_PX, bounds.width);
            const height = (width * img.height) / img.width;
            const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));
            const annotation: ImageStampAnnotation = {
              id: ctx.newId(),
              tool: 'imageStamp',
              page: e.page,
              schemaVersion: SCHEMA,
              createdAt: Date.now(),
              rect: {
                x: clamp(e.point.x - width / 2, bounds.x, bounds.x + bounds.width - width),
                y: clamp(e.point.y - height / 2, bounds.y, bounds.y + bounds.height - height),
                width,
                height,
              },
              dataBase64: img.dataBase64,
              format: img.format,
            };
            ctx.commit(annotation);
          })
          .finally(() => {
            picking = false;
          });
      },
    };
  },

  render(g, a, view) {
    const { x, y, width, height } = a.rect;
    const img = cachedImage(a, view.requestRedraw);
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

  serialize(a) {
    return { ...a, rect: { ...a.rect } };
  },

  deserialize(json) {
    expectSchema(json, SCHEMA);
    const format = json.format;
    if (format !== 'png' && format !== 'jpeg') throw new Error('"format" must be png or jpeg');
    return {
      ...baseOf(json),
      tool: 'imageStamp',
      rect: expectRect(json.rect, 'rect'),
      dataBase64: expectString(json, 'dataBase64'),
      format,
    };
  },

  compileToPrimitives(a) {
    return [{ kind: 'image', page: a.page, ...a.rect, dataBase64: a.dataBase64, format: a.format }];
  },
};
