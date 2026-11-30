import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DocumentMetadata } from '../../ipc/types';

vi.mock('../../ipc/commands', () => ({
  ipc: { pickMergeFiles: vi.fn(), closeDocument: vi.fn(async () => {}) },
}));

import { ipc } from '../../ipc/commands';
import { useOrganizer } from './organizerStore';

const meta = (docId: string, pageCount: number) =>
  ({ docId, fileName: `${docId}.pdf`, pageCount, pages: [] }) as unknown as DocumentMetadata;
const st = useOrganizer.getState;
const ids = () => st().pages.map((p) => p.id).join(',');
const plain = { ctrl: false, shift: false };

describe('organizer store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useOrganizer.setState({
      open: false,
      files: [],
      pages: [],
      selected: new Set(),
      anchor: null,
      undoStack: [],
      redoStack: [],
      compression: 'lossless',
      error: null,
    });
  });

  it('defaults compression to lossless', () => {
    expect(st().compression).toBe('lossless');
  });

  it('addFiles appends pages, cycles colors and dedupes docIds', () => {
    st().addFiles([meta('d1', 2), meta('d2', 1)]);
    st().addFiles([meta('d1', 2)]);
    expect(ids()).toBe('d1:1,d1:2,d2:1');
    expect(st().files.map((f) => [f.docId, f.name, f.colorIndex])).toEqual([
      ['d1', 'd1.pdf', 0],
      ['d2', 'd2.pdf', 1],
    ]);
    st().addFiles(Array.from({ length: 8 }, (_, i) => meta(`x${i}`, 1)));
    expect(st().files[9]?.colorIndex).toBe(1);
  });

  it('pickFiles adds picked files and records errors', async () => {
    vi.mocked(ipc.pickMergeFiles).mockResolvedValueOnce({ opened: [meta('d1', 1)], failed: [] });
    await st().pickFiles();
    expect(ids()).toBe('d1:1');
    expect(st().error).toBeNull();
    vi.mocked(ipc.pickMergeFiles).mockRejectedValueOnce(new Error('boom'));
    await st().pickFiles();
    expect(st().error).toContain('boom');
    vi.mocked(ipc.pickMergeFiles).mockResolvedValueOnce({ opened: [], failed: [] });
    await st().pickFiles();
    expect(st().error).toBeNull();
  });

  it('pickFiles reports each file that failed to open', async () => {
    vi.mocked(ipc.pickMergeFiles).mockResolvedValueOnce({
      opened: [meta('d1', 1)],
      failed: [
        { name: 'bad.pdf', message: 'not a PDF' },
        { name: 'big.pdf', message: 'too large' },
      ],
    });
    await st().pickFiles();
    expect(ids()).toBe('d1:1');
    expect(st().error).toBe("Couldn't open bad.pdf: not a PDF\nCouldn't open big.pdf: too large");
  });

  it('refuses password-protected files and closes them', () => {
    st().addFiles([meta('d1', 1), { ...meta('lock', 2), encrypted: true }]);
    expect(ids()).toBe('d1:1');
    expect(st().files.map((f) => f.docId)).toEqual(['d1']);
    expect(st().error).toBe("lock.pdf is password-protected and can't be merged.");
    expect(ipc.closeDocument).toHaveBeenCalledWith('lock');
  });

  it('refuses files without pages and closes them', () => {
    st().addFiles([meta('empty', 0)]);
    expect(st().files).toEqual([]);
    expect(st().error).toBe('empty.pdf has no pages.');
    expect(ipc.closeDocument).toHaveBeenCalledWith('empty');
  });

  it('pickFiles reports refused files together with failed ones', async () => {
    vi.mocked(ipc.pickMergeFiles).mockResolvedValueOnce({
      opened: [meta('empty', 0)],
      failed: [{ name: 'bad.pdf', message: 'not a PDF' }],
    });
    await st().pickFiles();
    expect(st().error).toBe("empty.pdf has no pages.\nCouldn't open bad.pdf: not a PDF");
  });

  it('move, undo, redo', () => {
    st().addFiles([meta('d1', 4)]);
    st().click('d1:4', plain);
    st().move(0);
    expect(ids()).toBe('d1:4,d1:1,d1:2,d1:3');
    st().undo();
    expect(ids()).toBe('d1:1,d1:2,d1:3,d1:4');
    st().redo();
    expect(ids()).toBe('d1:4,d1:1,d1:2,d1:3');
  });

  it('move is a no-op without history when nothing changes', () => {
    st().addFiles([meta('d1', 3)]);
    const before = st().undoStack.length;
    st().move(0);
    st().click('d1:2', plain);
    st().move(1);
    expect(st().undoStack.length).toBe(before);
  });

  it('deleteSelected is one undo step and clears the selection', () => {
    st().addFiles([meta('d1', 4)]);
    st().click('d1:1', plain);
    st().click('d1:3', { ctrl: true, shift: false });
    st().deleteSelected();
    expect(ids()).toBe('d1:2,d1:4');
    expect(st().selected.size).toBe(0);
    st().undo();
    expect(ids()).toBe('d1:1,d1:2,d1:3,d1:4');
  });

  it('removeFileById removes a file undoably, keeping the file entry', () => {
    st().addFiles([meta('d1', 2), meta('d2', 1)]);
    st().removeFileById('d1');
    expect(ids()).toBe('d2:1');
    expect(st().files).toHaveLength(2);
    st().undo();
    expect(ids()).toBe('d1:1,d1:2,d2:1');
  });

  it('caps history at 100', () => {
    st().addFiles([meta('d1', 2)]);
    for (let i = 0; i < 120; i++) {
      st().click('d1:1', plain);
      st().move(i % 2 ? 0 : 2);
    }
    expect(st().undoStack.length).toBe(100);
  });

  it('prunes selection after undo', () => {
    st().addFiles([meta('d1', 1)]);
    st().addFiles([meta('d2', 1)]);
    st().click('d2:1', plain);
    st().undo();
    expect(st().selected.size).toBe(0);
  });

  it('close(keep) closes the other documents and resets', async () => {
    st().addFiles([meta('d1', 1), meta('d2', 1), meta('d3', 1)]);
    st().setCompression('strong');
    await st().close('d2');
    expect(ipc.closeDocument).toHaveBeenCalledTimes(2);
    expect(ipc.closeDocument).toHaveBeenCalledWith('d1');
    expect(ipc.closeDocument).toHaveBeenCalledWith('d3');
    expect(ipc.closeDocument).not.toHaveBeenCalledWith('d2');
    expect(st().files).toEqual([]);
    expect(st().compression).toBe('lossless');
  });

  it('close hides the organizer first and closes files added while closing', async () => {
    st().openOrganizer();
    st().addFiles([meta('d1', 1)]);
    let release: () => void = () => {};
    vi.mocked(ipc.closeDocument).mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
    const closing = st().close();
    // Drops are routed to the viewer from now on.
    expect(st().open).toBe(false);
    // A pick that resolves while closing still adds its files.
    st().addFiles([meta('late', 1)]);
    release();
    await closing;
    expect(ipc.closeDocument).toHaveBeenCalledWith('d1');
    expect(ipc.closeDocument).toHaveBeenCalledWith('late');
    expect(st().files).toEqual([]);
  });
});
