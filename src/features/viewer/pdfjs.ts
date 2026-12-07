/** The single place pdf.js is configured. */

import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export { AnnotationLayer, AnnotationMode, TextLayer } from 'pdfjs-dist';
export type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';

type LinkService = Parameters<pdfjs.AnnotationLayer['render']>[0]['linkService'];

/**
 * Minimal link service for the form/link layer. Links never navigate the app's webview:
 * external URLs are shown as a tooltip only (opening them in the system browser comes later).
 */
export const inertLinkService = {
  externalLinkEnabled: false,
  externalLinkTarget: 0,
  externalLinkRel: 'noopener noreferrer nofollow',
  isInPresentationMode: false,
  pagesCount: 0,
  page: 1,
  rotation: 0,
  addLinkAttributes(link: HTMLAnchorElement, url: string) {
    link.href = '#';
    link.title = url;
    link.onclick = () => false;
  },
  getDestinationHash: () => '#',
  getAnchorUrl: () => '#',
  goToDestination: async () => {},
  goToPage: () => {},
  setHash: () => {},
  executeNamedAction: () => {},
  executeSetOCGState: async () => {},
} as unknown as LinkService;

export class PasswordRequiredError extends Error {
  constructor() {
    super('This PDF is password-protected. Password-protected PDFs are not supported yet.');
    this.name = 'PasswordRequiredError';
  }
}

/** `bytes` is transferred to the worker and becomes unusable afterwards. */
export async function loadPdf(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  const task = pdfjs.getDocument({
    data: bytes,
    // Our CSP has no 'unsafe-eval'.
    isEvalSupported: false,
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
  });
  try {
    return await task.promise;
  } catch (e) {
    if (e instanceof Error && e.name === 'PasswordException') throw new PasswordRequiredError();
    throw e;
  }
}

export function isRenderCancelled(e: unknown): boolean {
  return e instanceof Error && e.name === 'RenderingCancelledException';
}
