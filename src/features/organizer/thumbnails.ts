/**
 * Page thumbnails for the organizer: one pdf.js document per docId (loaded on first request,
 * shared by all its tiles), each page rendered once per width into a PNG object URL.
 * Rearranging tiles never re-renders: results are cached per `docId:page:width`.
 */

import { ipc } from '../../ipc/commands';
import { loadPdf, type PDFDocumentProxy } from '../viewer/pdfjs';

const MAX_CONCURRENT = 4;

interface DocEntry {
  pdf: Promise<PDFDocumentProxy>;
  /** key `${page}:${width}` → object URL */
  thumbs: Map<string, Promise<string>>;
}

const docs = new Map<string, DocEntry>();

// A tiny FIFO limiter so a 500-page grid doesn't render everything at once.
let active = 0;
const waiting: (() => void)[] = [];
async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) await new Promise<void>((resolve) => waiting.push(resolve));
  active++;
  try {
    return await task();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

class ThumbnailReleasedError extends Error {
  constructor() {
    super('thumbnail released');
    this.name = 'ThumbnailReleasedError';
  }
}

function entryFor(docId: string): DocEntry {
  let entry = docs.get(docId);
  if (!entry) {
    const pdf = ipc.readDocumentBytes(docId).then(loadPdf);
    entry = { pdf, thumbs: new Map() };
    docs.set(docId, entry);
    // Let a later request retry after a failed load.
    const failed = entry;
    pdf.catch(() => {
      if (docs.get(docId) === failed) docs.delete(docId);
    });
  }
  return entry;
}

async function render(docId: string, entry: DocEntry, page: number, widthPx: number): Promise<string> {
  const live = () => docs.get(docId) === entry;
  if (!live()) throw new ThumbnailReleasedError();
  const pdf = await entry.pdf;
  if (!live()) throw new ThumbnailReleasedError();
  const pdfPage = await pdf.getPage(page);
  try {
    const base = pdfPage.getViewport({ scale: 1 });
    const viewport = pdfPage.getViewport({ scale: widthPx / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('canvas 2D context unavailable');
    await pdfPage.render({ canvasContext: context, viewport }).promise;
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    canvas.width = canvas.height = 0;
    if (!blob) throw new Error('could not encode thumbnail');
    if (!live()) throw new ThumbnailReleasedError();
    return URL.createObjectURL(blob);
  } finally {
    pdfPage.cleanup();
  }
}

/** Object URL of page `page` (1-based) rendered `widthPx` device pixels wide. */
export function getThumbnail(docId: string, page: number, widthPx: number): Promise<string> {
  const entry = entryFor(docId);
  const key = `${page}:${widthPx}`;
  const cached = entry.thumbs.get(key);
  if (cached) return cached;
  const url = limited(() => render(docId, entry, page, widthPx));
  entry.thumbs.set(key, url);
  url.catch(() => {
    if (entry.thumbs.get(key) === url) entry.thumbs.delete(key);
  });
  return url;
}

export function isThumbnailReleased(e: unknown): boolean {
  return e instanceof ThumbnailReleasedError;
}

/** Revokes every URL of these documents and destroys their pdf.js documents. */
export async function releaseThumbnails(docIds: string[]): Promise<void> {
  const work: Promise<unknown>[] = [];
  for (const docId of docIds) {
    const entry = docs.get(docId);
    if (!entry) continue;
    docs.delete(docId);
    for (const url of entry.thumbs.values()) work.push(url.then(URL.revokeObjectURL, () => {}));
    entry.thumbs.clear();
    work.push(entry.pdf.then((pdf) => pdf.destroy(), () => {}));
  }
  await Promise.allSettled(work);
}
