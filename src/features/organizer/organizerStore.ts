import { create } from 'zustand';

import { ipc } from '../../ipc/commands';
import type { Compression, DocumentMetadata } from '../../ipc/types';
import { movePages, removeFile, removePages, selectClick, type OrgFile, type PageRef } from './arrange';

const HISTORY_CAP = 100;
const COLOR_COUNT = 8;

interface Click {
  ctrl: boolean;
  shift: boolean;
}

interface OrganizerState {
  open: boolean;
  files: OrgFile[];
  pages: PageRef[];
  selected: Set<string>;
  anchor: string | null;
  undoStack: PageRef[][];
  redoStack: PageRef[][];
  compression: Compression;
  error: string | null;
  openOrganizer(): void;
  addFiles(metas: DocumentMetadata[]): void;
  pickFiles(): Promise<void>;
  move(insertIndex: number): void;
  deleteSelected(): void;
  removeFileById(docId: string): void;
  click(id: string, mods: Click): void;
  selectAll(): void;
  clearSelection(): void;
  undo(): void;
  redo(): void;
  setCompression(c: Compression): void;
  close(keepDocId?: string): Promise<void>;
}

const initial = () => ({
  open: false,
  files: [] as OrgFile[],
  pages: [] as PageRef[],
  selected: new Set<string>(),
  anchor: null as string | null,
  undoStack: [] as PageRef[][],
  redoStack: [] as PageRef[][],
  compression: 'lossless' as Compression,
  error: null as string | null,
});

const sameOrder = (a: PageRef[], b: PageRef[]) => a.length === b.length && a.every((p, i) => p.id === b[i]?.id);

/** Keeps only selected ids (and the anchor) that are still among `pages`. */
function prune(pages: PageRef[], selected: Set<string>, anchor: string | null) {
  const present = new Set(pages.map((p) => p.id));
  return {
    selected: new Set([...selected].filter((id) => present.has(id))),
    anchor: anchor !== null && present.has(anchor) ? anchor : null,
  };
}

export const useOrganizer = create<OrganizerState>()((set, get) => {
  /** Applies a new page list as one undo step; no-op when unchanged. */
  const commit = (next: PageRef[], extra: Partial<OrganizerState> = {}) => {
    const { pages, undoStack, selected, anchor } = get();
    if (sameOrder(pages, next)) return;
    set({
      ...extra,
      pages: next,
      undoStack: [...undoStack, pages].slice(-HISTORY_CAP),
      redoStack: [],
      ...prune(next, selected, anchor),
      error: null,
    });
  };

  return {
    ...initial(),

    openOrganizer() {
      set({ open: true });
    },

    addFiles(metas) {
      const { files } = get();
      const known = new Set(files.map((f) => f.docId));
      const added: OrgFile[] = [];
      const newPages: PageRef[] = [];
      const refused: string[] = [];
      for (const m of metas) {
        if (known.has(m.docId)) continue;
        const problem = m.encrypted
          ? `${m.fileName} is password-protected and can't be merged.`
          : m.pageCount === 0
            ? `${m.fileName} has no pages.`
            : null;
        if (problem) {
          // Never listed in `files`, so close() would not release it: do it now.
          refused.push(problem);
          void ipc.closeDocument(m.docId).catch(() => {});
          continue;
        }
        known.add(m.docId);
        added.push({
          docId: m.docId,
          name: m.fileName,
          pageCount: m.pageCount,
          colorIndex: (files.length + added.length) % COLOR_COUNT,
        });
        for (let page = 1; page <= m.pageCount; page++) {
          newPages.push({ id: `${m.docId}:${page}`, docId: m.docId, page });
        }
      }
      if (added.length > 0) commit([...get().pages, ...newPages], { files: [...files, ...added] });
      if (refused.length > 0) set({ error: refused.join('\n') });
    },

    async pickFiles() {
      try {
        const { opened, failed } = await ipc.pickMergeFiles();
        set({ error: null });
        get().addFiles(opened);
        const messages = failed.map((f) => `Couldn't open ${f.name}: ${f.message}`);
        if (messages.length > 0) set({ error: [get().error, ...messages].filter(Boolean).join('\n') });
      } catch (e) {
        set({ error: e instanceof Error ? e.message : String(e) });
      }
    },

    move(insertIndex) {
      const { pages, selected } = get();
      if (selected.size === 0) return;
      commit(movePages(pages, selected, insertIndex));
    },

    deleteSelected() {
      const { pages, selected } = get();
      if (selected.size === 0) return;
      commit(removePages(pages, selected));
    },

    removeFileById(docId) {
      commit(removeFile(get().pages, docId));
    },

    click(id, mods) {
      const { pages, selected, anchor } = get();
      set(selectClick(pages, selected, anchor, id, mods));
    },

    selectAll() {
      set({ selected: new Set(get().pages.map((p) => p.id)) });
    },

    clearSelection() {
      set({ selected: new Set(), anchor: null });
    },

    undo() {
      const { undoStack, redoStack, pages, selected, anchor } = get();
      const prev = undoStack[undoStack.length - 1];
      if (!prev) return;
      set({
        pages: prev,
        undoStack: undoStack.slice(0, -1),
        redoStack: [...redoStack, pages],
        ...prune(prev, selected, anchor),
      });
    },

    redo() {
      const { undoStack, redoStack, pages, selected, anchor } = get();
      const next = redoStack[redoStack.length - 1];
      if (!next) return;
      set({
        pages: next,
        redoStack: redoStack.slice(0, -1),
        undoStack: [...undoStack, pages].slice(-HISTORY_CAP),
        ...prune(next, selected, anchor),
      });
    },

    setCompression(compression) {
      set({ compression });
    },

    async close(keepDocId) {
      const { files } = get();
      // Hidden first, so documents dropped meanwhile go to the viewer, not to this store.
      set({ open: false });
      const release = (list: OrgFile[]) =>
        Promise.allSettled(list.filter((f) => f.docId !== keepDocId).map((f) => ipc.closeDocument(f.docId)));
      await release(files);
      // Files added while closing (a pick that resolved late) would otherwise leak.
      const closed = new Set(files.map((f) => f.docId));
      const late = get().files.filter((f) => !closed.has(f.docId));
      set(initial());
      await release(late);
    },
  };
});
