import type { MergeResult } from '../../ipc/types';

const MB = 1024 * 1024;

export function fileNameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export const formatMb = (bytes: number) => (bytes / MB).toFixed(1);

/** `Saved <name> — <n> pages, <inputMB> MB → <outMB> MB` */
export function formatSavedNotice(result: Pick<MergeResult, 'path' | 'pageCount' | 'inputBytes' | 'bytesWritten'>): string {
  return `Saved ${fileNameOf(result.path)} — ${result.pageCount} pages, ${formatMb(result.inputBytes)} MB → ${formatMb(result.bytesWritten)} MB`;
}
