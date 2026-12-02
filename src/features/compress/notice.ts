import type { CompressResult } from '../../ipc/types';
import { fileNameOf, formatMb } from '../organizer/savedNotice';

/** Whole-percent reduction, e.g. 18.4 MB → 6.1 MB is 67. Never negative. */
export function savedPercent(inputBytes: number, bytesWritten: number): number {
  if (inputBytes <= 0 || bytesWritten >= inputBytes) return 0;
  return Math.round((1 - bytesWritten / inputBytes) * 100);
}

/** `Saved <name> — 18.4 MB → 6.1 MB (−67%)`, or `Saved <name> — 18.4 MB (no change)`. */
export function formatCompressNotice(result: Pick<CompressResult, 'path' | 'inputBytes' | 'bytesWritten'>): string {
  const name = fileNameOf(result.path);
  const percent = savedPercent(result.inputBytes, result.bytesWritten);
  if (result.bytesWritten >= result.inputBytes) return `Saved ${name} — ${formatMb(result.inputBytes)} MB (no change)`;
  return `Saved ${name} — ${formatMb(result.inputBytes)} MB → ${formatMb(result.bytesWritten)} MB (−${percent}%)`;
}

/** `840 KB` below 1 MB, otherwise `6.1 MB`. */
export function formatSize(bytes: number): string {
  const KB = 1024;
  if (bytes < KB * KB) return `${Math.max(1, Math.round(bytes / KB))} KB`;
  return `${formatMb(bytes)} MB`;
}

/** What an option shows for its estimate, or `null` while it is still running. */
export function estimateLabel(
  inputBytes: number,
  estimate: number | null | undefined,
): { size: string; change: string } | null {
  if (estimate === undefined) return null;
  if (estimate === null) return { size: '—', change: 'No estimate' };
  const percent = savedPercent(inputBytes, estimate);
  return { size: `≈ ${formatSize(estimate)}`, change: percent > 0 ? `−${percent}%` : 'No smaller' };
}
