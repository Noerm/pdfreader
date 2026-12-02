/** DTO mirrors of src-tauri/src/models/mod.rs. Change both together. */

import type { DrawPrimitive, PageOp } from '../plugins/primitives';

export interface PageInfo {
  /** 1-based source page number — the stable page identity. */
  number: number;
  /** Crop box size in points, before rotation. */
  widthPt: number;
  heightPt: number;
  rotation: number;
  mediaBox: [number, number, number, number];
  cropBox: [number, number, number, number];
}

export interface DocumentMetadata {
  docId: string;
  fileName: string;
  sha256: string;
  fileSizeBytes: number;
  pdfVersion: string;
  title: string | null;
  author: string | null;
  /** Viewable, but export is refused. */
  encrypted: boolean;
  pageCount: number;
  pages: PageInfo[];
}

export type ExportMode = 'flatten' | 'annotations';

export interface ExportOptions {
  mode?: ExportMode;
  suggestedFileName?: string | null;
}

export interface SavePdfPayload {
  docId: string;
  primitives: DrawPrimitive[];
  pageOps: PageOp[];
  options?: ExportOptions;
}

export interface ExportResult {
  path: string;
  bytesWritten: number;
  pageCount: number;
  elapsedMs: number;
  overwroteSource: boolean;
  warnings: string[];
}

/** A picked file that could not be opened. */
export interface PickFailure {
  name: string;
  message: string;
}
/** `pick_merge_files`: both lists are empty when the picker is cancelled. */
export interface PickMergeResult {
  opened: DocumentMetadata[];
  failed: PickFailure[];
}

export type Compression = 'off' | 'lossless' | 'normal' | 'strong';
export interface MergePageRef {
  docId: string;
  page: number;
}
export interface MergePayload {
  pages: MergePageRef[];
  compression: Compression;
  suggestedFileName?: string;
}
export interface MergeResult extends ExportResult {
  inputBytes: number;
  opened: DocumentMetadata;
}

export interface CompressPayload {
  docId: string;
  compression: Compression;
  suggestedFileName?: string;
}
/** Same shape as a merge result: sizes before and after, and the saved file already loaded. */
export type CompressResult = MergeResult;

export interface DraftDocument {
  schemaVersion: number;
  docSha256: string;
  updatedAtMs: number;
  /** Tool-owned JSON (see plugins/types.ts AnnotationJSON). */
  annotations: unknown[];
  pageOps: PageOp[];
}
