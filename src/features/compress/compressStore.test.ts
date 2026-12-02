import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompressResult, DocumentMetadata } from '../../ipc/types';

vi.mock('../../ipc/commands', () => ({
  ipc: {
    openDocument: vi.fn(),
    closeDocument: vi.fn(async () => {}),
    compressDocument: vi.fn(),
    estimateCompressedSize: vi.fn(async () => 1000),
    setFormBytes: vi.fn(async () => {}),
  },
}));

// The viewer's document store, reduced to what Compress reads.
const viewer = vi.hoisted(() => ({
  state: { status: 'empty', meta: null as unknown, pdf: null as unknown, load: async (_m: unknown) => {} },
}));
vi.mock('../../stores/documentStore', () => ({
  useDocumentStore: { getState: () => viewer.state },
  describeError: (e: unknown) => String(e),
  onDocumentChanged: () => () => {},
}));

import { ipc } from '../../ipc/commands';
import { useAppMode } from '../../stores/appModeStore';
import { useCompress } from './compressStore';

const meta = (docId: string) => ({ docId, fileName: `${docId}.pdf`, pageCount: 1 }) as unknown as DocumentMetadata;
const result = (docId: string) => ({ opened: meta(docId), path: `/x/${docId}.pdf` }) as unknown as CompressResult;
const st = useCompress.getState;
const closed = () => vi.mocked(ipc.closeDocument).mock.calls.map(([id]) => id);

describe('compress store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    viewer.state = { status: 'empty', meta: null, pdf: null, load: vi.fn(async () => {}) };
    useCompress.setState({
      file: null,
      ownsFile: false,
      level: 'lossless',
      estimates: {},
      saving: false,
      result: null,
      error: null,
    });
  });

  it('starts with the viewer document, which it never closes', () => {
    viewer.state = { ...viewer.state, status: 'ready', meta: meta('viewer') };
    st().open();
    expect(useAppMode.getState().view).toBe('compress');
    expect(st().file?.docId).toBe('viewer');
    expect(st().ownsFile).toBe(false);
    st().close();
    expect(closed()).toEqual([]);
    expect(useAppMode.getState().view).toBe('viewer');
  });

  it('closes a picked file when it is replaced and when the screen closes', async () => {
    st().open();
    vi.mocked(ipc.openDocument).mockResolvedValueOnce(meta('a')).mockResolvedValueOnce(meta('b'));
    await st().pickFile();
    await st().pickFile();
    expect(closed()).toEqual(['a']);
    st().useDroppedFile(meta('c'));
    expect(closed()).toEqual(['a', 'b']);
    st().close();
    expect(closed()).toEqual(['a', 'b', 'c']);
    expect(useAppMode.getState().view).toBe('hub');
  });

  it('a pick that finishes after the screen closed is released', async () => {
    st().open();
    let resolve!: (m: DocumentMetadata) => void;
    vi.mocked(ipc.openDocument).mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const picking = st().pickFile();
    st().close();
    resolve(meta('late'));
    await picking;
    expect(closed()).toEqual(['late']);
    expect(st().file).toBeNull();
  });

  it('saves at the chosen level and closes the previous result', async () => {
    st().open();
    st().useDroppedFile(meta('src'));
    st().setLevel('strong');
    vi.mocked(ipc.compressDocument).mockResolvedValueOnce(result('out1')).mockResolvedValueOnce(result('out2'));
    await st().save();
    expect(ipc.compressDocument).toHaveBeenCalledWith({ docId: 'src', compression: 'strong' });
    await st().save();
    expect(st().result?.opened.docId).toBe('out2');
    expect(closed()).toEqual(['out1']);
  });

  it('a save that finishes after the screen closed only cleans up', async () => {
    st().open();
    st().useDroppedFile(meta('src'));
    let resolve!: (r: CompressResult) => void;
    vi.mocked(ipc.compressDocument).mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const saving = st().save();
    st().close();
    resolve(result('late'));
    await saving;
    expect(st().result).toBeNull();
    expect(closed()).toEqual(['src', 'late']);
  });

  it('Open in editor hands the result to the viewer instead of closing it', async () => {
    st().open();
    st().useDroppedFile(meta('src'));
    vi.mocked(ipc.compressDocument).mockResolvedValueOnce(result('out'));
    await st().save();
    await st().openInEditor();
    expect(viewer.state.load).toHaveBeenCalledWith(meta('out'));
    expect(closed()).toEqual(['src']);
    expect(st().result).toBeNull();
  });

  it('sends unsaved form values of the viewer document first', async () => {
    const saveDocument = vi.fn(async () => new Uint8Array([1]));
    viewer.state = {
      ...viewer.state,
      status: 'ready',
      meta: meta('viewer'),
      pdf: { annotationStorage: { size: 2 }, saveDocument },
    };
    st().open();
    vi.mocked(ipc.compressDocument).mockResolvedValueOnce(null);
    await st().save();
    expect(ipc.setFormBytes).toHaveBeenCalledWith('viewer', new Uint8Array([1]));
    expect(st().saving).toBe(false);
  });

  it('estimates each level in turn and records failures as null', async () => {
    const sizes: Record<string, number> = { lossless: 900, normal: 500 };
    vi.mocked(ipc.estimateCompressedSize).mockImplementation(async (_id, level) => {
      if (level === 'strong') throw new Error('boom');
      return sizes[level]!;
    });
    st().open();
    st().useDroppedFile(meta('src'));
    await vi.waitFor(() => expect(Object.keys(st().estimates)).toHaveLength(3));
    expect(st().estimates).toEqual({ lossless: 900, normal: 500, strong: null });
    expect(vi.mocked(ipc.estimateCompressedSize).mock.calls).toEqual([
      ['src', 'lossless'],
      ['src', 'normal'],
      ['src', 'strong'],
    ]);
  });

  it('drops estimates for a file that was replaced', async () => {
    let resolve!: (n: number) => void;
    vi.mocked(ipc.estimateCompressedSize)
      .mockReturnValueOnce(new Promise((r) => (resolve = r)))
      .mockImplementation(async () => 42);
    st().open();
    st().useDroppedFile(meta('old'));
    st().useDroppedFile(meta('new'));
    resolve(999);
    await vi.waitFor(() => expect(Object.keys(st().estimates)).toHaveLength(3));
    expect(st().estimates).toEqual({ lossless: 42, normal: 42, strong: 42 });
    // The old file's run stopped after its first level.
    expect(vi.mocked(ipc.estimateCompressedSize).mock.calls.filter(([id]) => id === 'old')).toHaveLength(1);
  });

  it('does not estimate encrypted files', async () => {
    st().open();
    st().useDroppedFile({ ...meta('locked'), encrypted: true });
    await Promise.resolve();
    expect(ipc.estimateCompressedSize).not.toHaveBeenCalled();
    expect(st().estimates).toEqual({});
  });
});
