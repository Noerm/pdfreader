import { describe, expect, it } from 'vitest';

import { estimateLabel, formatCompressNotice, formatSize, savedPercent } from './notice';

const MB = 1024 * 1024;

describe('compress notice', () => {
  it('reports sizes and the reduction', () => {
    expect(formatCompressNotice({ path: 'C:\\docs\\scan-compressed.pdf', inputBytes: 18.4 * MB, bytesWritten: 6.1 * MB })).toBe(
      'Saved scan-compressed.pdf — 18.4 MB → 6.1 MB (−67%)',
    );
  });

  it('says "no change" when the file could not be made smaller', () => {
    expect(formatCompressNotice({ path: '/a/b.pdf', inputBytes: 2 * MB, bytesWritten: 2 * MB })).toBe(
      'Saved b.pdf — 2.0 MB (no change)',
    );
  });

  it('never reports a negative or undefined percentage', () => {
    expect(savedPercent(100, 150)).toBe(0);
    expect(savedPercent(0, 0)).toBe(0);
    expect(savedPercent(100, 1)).toBe(99);
  });
});

describe('size estimates', () => {
  it('uses KB below 1 MB', () => {
    expect(formatSize(300 * 1024)).toBe('300 KB');
    expect(formatSize(10)).toBe('1 KB');
    expect(formatSize(2.7 * MB)).toBe('2.7 MB');
  });

  it('labels running, failed, smaller and unchanged estimates', () => {
    expect(estimateLabel(2 * MB, undefined)).toBeNull();
    expect(estimateLabel(2 * MB, null)).toEqual({ size: '—', change: 'No estimate' });
    expect(estimateLabel(2 * MB, 0.5 * MB)).toEqual({ size: '≈ 512 KB', change: '−75%' });
    expect(estimateLabel(2 * MB, 2 * MB)).toEqual({ size: '≈ 2.0 MB', change: 'No smaller' });
  });
});
