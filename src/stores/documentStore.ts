import { create } from 'zustand';

import { loadPdf, type PDFDocumentProxy } from '../features/viewer/pdfjs';
import { clampZoom } from '../features/viewer/layout';
import { IpcError } from '../ipc/errors';
import { ipc } from '../ipc/commands';
import type { DocumentMetadata } from '../ipc/types';

type Status = 'empty' | 'loading' | 'ready' | 'error';

interface DocumentState {
  status: Status;
  meta: DocumentMetadata | null;
  pdf: PDFDocumentProxy | null;
  /** pdf.getFieldObjects(); null when the PDF has no fillable fields. */
  fieldObjects: Record<string, unknown[]> | null;
  /** A form field value changed since the document was opened or last exported. */
  formsDirty: boolean;
  error: string | null;
  /** Non-error message, e.g. "Saved to …". */
  notice: string | null;
  /** 1 = 100% (physical size). */
  zoom: number;
  /** 1-based, for display. */
  currentPage: number;

  /** Loads a document the backend has already opened (picker or drag-and-drop). */
  load(meta: DocumentMetadata): Promise<void>;
  /** Shows the native picker, then loads. */
  openWithPicker(): Promise<void>;
  close(): Promise<void>;
  setZoom(zoom: number): void;
  setCurrentPage(page: number): void;
  setError(error: string | null): void;
  setNotice(notice: string | null): void;
  markFormsSaved(): void;
}

export function describeError(e: unknown): string {
  if (e instanceof IpcError) return `${e.message} (${e.code})`;
  return e instanceof Error ? e.message : String(e);
}

/** Increments on every load so a slow, superseded load can't overwrite a newer one. */
let loadGeneration = 0;

/** Called with the new document whenever one finishes loading (other stores reset on it). */
const loadListeners = new Set<(meta: DocumentMetadata | null) => void>();
export function onDocumentChanged(listener: (meta: DocumentMetadata | null) => void): () => void {
  loadListeners.add(listener);
  return () => loadListeners.delete(listener);
}

async function release(meta: DocumentMetadata | null, pdf: PDFDocumentProxy | null) {
  await pdf?.destroy();
  if (meta) await ipc.closeDocument(meta.docId).catch(() => {});
}

export const useDocumentStore = create<DocumentState>()((set, get) => ({
  status: 'empty',
  meta: null,
  pdf: null,
  fieldObjects: null,
  formsDirty: false,
  error: null,
  notice: null,
  zoom: 1,
  currentPage: 1,

  async load(meta) {
    const generation = ++loadGeneration;
    const previous = get();
    set({ status: 'loading', meta, pdf: null, fieldObjects: null, formsDirty: false, error: null, notice: null, currentPage: 1 });
    loadListeners.forEach((l) => l(meta));
    void release(previous.meta?.docId === meta.docId ? null : previous.meta, previous.pdf);

    try {
      const bytes = await ipc.readDocumentBytes(meta.docId);
      const pdf = await loadPdf(bytes);
      const fields = (await pdf.getFieldObjects()) as Record<string, unknown[]> | null;
      if (generation !== loadGeneration) {
        await release(meta, pdf);
        return;
      }
      pdf.annotationStorage.onSetModified = () => set({ formsDirty: true });
      const hasFields = fields !== null && Object.keys(fields).length > 0;
      set({
        status: 'ready',
        pdf,
        fieldObjects: hasFields ? fields : null,
        notice: hasFields ? 'This PDF has fillable fields: click a field to type in it.' : null,
      });
    } catch (e) {
      if (generation !== loadGeneration) return;
      set({ status: 'error', error: describeError(e) });
    }
  },

  async openWithPicker() {
    try {
      const meta = await ipc.openDocument();
      if (meta) await get().load(meta);
    } catch (e) {
      set({ error: describeError(e) });
    }
  },

  async close() {
    loadGeneration++;
    const { meta, pdf } = get();
    set({ status: 'empty', meta: null, pdf: null, fieldObjects: null, formsDirty: false, error: null, currentPage: 1 });
    loadListeners.forEach((l) => l(null));
    await release(meta, pdf);
  },

  setZoom(zoom) {
    set({ zoom: clampZoom(zoom) });
  },

  setCurrentPage(page) {
    if (page !== get().currentPage) set({ currentPage: page });
  },

  setError(error) {
    set({ error });
  },

  setNotice(notice) {
    set({ notice });
  },

  markFormsSaved() {
    get().pdf?.annotationStorage.resetModified();
    set({ formsDirty: false });
  },
}));
