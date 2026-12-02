/**
 * The ONLY module that calls Tauri's invoke()/listen(). Everything else imports `ipc`.
 * No function here accepts a filesystem path: Rust owns dialogs and paths.
 */

import { invoke, type InvokeArgs, type InvokeOptions } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import { IpcError } from './errors';
import type {
  Compression,
  CompressPayload,
  CompressResult,
  DocumentMetadata,
  DraftDocument,
  ExportResult,
  MergePayload,
  MergeResult,
  PickMergeResult,
  SavePdfPayload,
} from './types';

async function call<T>(command: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
  try {
    return await invoke<T>(command, args, options);
  } catch (raw) {
    throw IpcError.from(command, raw);
  }
}

export const ipc = {
  /** Native file picker. `null` when cancelled. */
  openDocument: () => call<DocumentMetadata | null>('open_document'),

  /** Raw bytes for `pdfjs.getDocument({ data })` — transferred as binary, not JSON. */
  readDocumentBytes: async (docId: string) =>
    new Uint8Array(await call<ArrayBuffer>('read_document_bytes', { docId })),

  closeDocument: (docId: string) => call<void>('close_document', { docId }),

  /** Hands the backend the PDF with filled-in form values; export then starts from it. Binary body. */
  setFormBytes: (docId: string, bytes: Uint8Array) =>
    call<void>('set_form_bytes', bytes, { headers: { 'x-doc-id': docId } }),

  /** Native save dialog + flatten. `null` when cancelled. */
  exportDocument: (payload: SavePdfPayload) => call<ExportResult | null>('export_document', { payload }),

  /** Native multi-file picker; opens each pick, listing failures in `failed`. Both empty when cancelled. */
  pickMergeFiles: () => call<PickMergeResult>('pick_merge_files'),

  /** Native save dialog + merge of the listed pages. `null` when cancelled. */
  mergeDocuments: (payload: MergePayload) => call<MergeResult | null>('merge_documents', { payload }),

  /** Native save dialog + single-file compression; never overwrites the source. `null` when cancelled. */
  compressDocument: (payload: CompressPayload) => call<CompressResult | null>('compress_document', { payload }),

  /** Bytes `compressDocument` would write at this level; runs the compression in memory, writes nothing. */
  estimateCompressedSize: (docId: string, compression: Compression) =>
    call<number>('estimate_compressed_size', { docId, compression }),

  saveDraft: (draft: DraftDocument) => call<void>('save_draft', { draft }),
  loadDraft: (sha256: string) => call<DraftDocument | null>('load_draft', { sha256 }),
  deleteDraft: (sha256: string) => call<void>('delete_draft', { sha256 }),
} as const;

/** Fires when a PDF is dropped onto the window and opened by the backend. */
export function onDocumentOpened(handler: (meta: DocumentMetadata) => void): Promise<UnlistenFn> {
  return listen<DocumentMetadata>('document-opened', (event) => handler(event.payload));
}
