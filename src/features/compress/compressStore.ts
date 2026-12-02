import { create } from 'zustand';

import { ipc } from '../../ipc/commands';
import type { Compression, CompressResult, DocumentMetadata } from '../../ipc/types';
import { useAppMode } from '../../stores/appModeStore';
import { describeError, useDocumentStore } from '../../stores/documentStore';

/** Off is not offered: re-saving without compression would not make anything smaller. */
export type CompressLevel = Exclude<Compression, 'off'>;

/** Estimated in this order, so the cheap lossless figure appears first. */
export const COMPRESS_LEVELS: readonly CompressLevel[] = ['lossless', 'normal', 'strong'];

/** Bytes a save would write; `null` if the estimate failed; absent while still running. */
export type Estimates = Partial<Record<CompressLevel, number | null>>;

interface CompressState {
  file: DocumentMetadata | null;
  /** This screen opened `file` (picker or drop) and must close it; false for the viewer's document. */
  ownsFile: boolean;
  level: CompressLevel;
  /** For `file`: filled in level by level as each in-memory run finishes. */
  estimates: Estimates;
  saving: boolean;
  /** The last save. Its document is loaded in the backend until opened in the editor or dismissed. */
  result: CompressResult | null;
  error: string | null;

  /** Shows the screen, starting with the viewer's document if one is open. */
  open(): void;
  /** Leaves for the hub, releasing everything this screen opened. */
  close(): void;
  pickFile(): Promise<void>;
  /** Uses a document the backend already opened (drop on the window); this screen owns it. */
  useDroppedFile(meta: DocumentMetadata): void;
  setLevel(level: CompressLevel): void;
  save(): Promise<void>;
  openInEditor(): Promise<void>;
  dismissResult(): void;
  dismissError(): void;
}

const closeDoc = (docId: string) => void ipc.closeDocument(docId).catch(() => {});

/** Bumped on open/close so a save that finishes after the screen closed only cleans up. */
let session = 0;
/** Bumped whenever the file changes, so estimates for an old file are dropped. */
let estimateRun = 0;

export const useCompress = create<CompressState>()((set, get) => {
  const releaseFile = () => {
    const { file, ownsFile } = get();
    if (file && ownsFile) closeDoc(file.docId);
    estimateRun++;
    set({ file: null, ownsFile: false, estimates: {} });
  };
  /**
   * Runs each level in turn (one at a time: a big file is held in memory several times over
   * while it is compressed). Encrypted files cannot be compressed, so they are not estimated.
   */
  const estimate = async (file: DocumentMetadata) => {
    const run = ++estimateRun;
    set({ estimates: {} });
    if (file.encrypted) return;
    for (const level of COMPRESS_LEVELS) {
      let size: number | null;
      try {
        size = await ipc.estimateCompressedSize(file.docId, level);
      } catch {
        size = null;
      }
      if (run !== estimateRun) return;
      set({ estimates: { ...get().estimates, [level]: size } });
    }
  };
  const releaseResult = () => {
    const { result } = get();
    if (result) closeDoc(result.opened.docId);
    set({ result: null });
  };
  const replaceFile = (file: DocumentMetadata, ownsFile: boolean) => {
    releaseFile();
    releaseResult();
    set({ file, ownsFile, error: null });
    void estimate(file);
  };

  return {
    file: null,
    ownsFile: false,
    level: 'lossless',
    estimates: {},
    saving: false,
    result: null,
    error: null,

    open() {
      session++;
      releaseFile();
      releaseResult();
      const viewer = useDocumentStore.getState();
      set({ saving: false, error: null });
      if (viewer.status === 'ready' && viewer.meta) {
        set({ file: viewer.meta, ownsFile: false });
        void estimate(viewer.meta);
      }
      useAppMode.getState().setView('compress');
    },

    close() {
      session++;
      releaseFile();
      releaseResult();
      set({ saving: false, error: null });
      useAppMode.getState().setView(useDocumentStore.getState().meta ? 'viewer' : 'hub');
    },

    async pickFile() {
      const mine = session;
      try {
        const meta = await ipc.openDocument();
        if (!meta) return;
        if (mine !== session) return closeDoc(meta.docId);
        replaceFile(meta, true);
      } catch (e) {
        if (mine === session) set({ error: describeError(e) });
      }
    },

    useDroppedFile(meta) {
      replaceFile(meta, true);
    },

    setLevel(level) {
      set({ level });
    },

    async save() {
      const { file, level, ownsFile } = get();
      if (!file || get().saving) return;
      const mine = session;
      set({ saving: true, error: null });
      try {
        // Form values typed in the viewer live in pdf.js until handed to the backend.
        const viewer = useDocumentStore.getState();
        if (!ownsFile && viewer.meta?.docId === file.docId && viewer.pdf && viewer.pdf.annotationStorage.size > 0) {
          await ipc.setFormBytes(file.docId, await viewer.pdf.saveDocument());
        }
        const result = await ipc.compressDocument({ docId: file.docId, compression: level });
        if (!result) return;
        if (mine !== session) return closeDoc(result.opened.docId);
        releaseResult();
        set({ result });
      } catch (e) {
        if (mine === session) set({ error: describeError(e) });
      } finally {
        if (mine === session) set({ saving: false });
      }
    },

    async openInEditor() {
      const { result } = get();
      if (!result) return;
      // The viewer owns the saved document from now on.
      set({ result: null });
      session++;
      releaseFile();
      set({ saving: false, error: null });
      await useDocumentStore.getState().load(result.opened);
    },

    dismissResult() {
      releaseResult();
    },

    dismissError() {
      set({ error: null });
    },
  };
});
