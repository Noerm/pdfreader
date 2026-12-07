import { create } from 'zustand';

import type { AnnotationBase } from '../plugins/types';
import type { Rgb, StandardFont } from '../plugins/primitives';
import { setTransparentBackground, type ImageStampAnnotation } from '../plugins/tools/imageStamp';
import { onDocumentChanged } from './documentStore';

/** `before` → `after` for a single annotation (null = absent). */
interface Change {
  before: AnnotationBase | null;
  after: AnnotationBase | null;
  /** z-order position a removed annotation had, so undo can put it back there. */
  index?: number;
}

/** One undoable step: all its changes apply (and undo) together. */
type Batch = Change[];

/** Style for new text; also what the toolbar's text controls change. */
export interface TextStyle {
  font: StandardFont;
  /** Points. */
  fontSize: number;
  /** Points added after every character. */
  letterSpacing: number;
  bold: boolean;
  italic: boolean;
}

/** 'select' is the host's own mode (text selection, form fields, picking annotations). */
export const SELECT_TOOL = 'select';

const DEFAULT_COLORS: Record<string, Rgb> = {
  textBox: [0, 0, 0],
  highlight: [1, 0.85, 0],
  ink: [0.1, 0.25, 0.8],
  rectangle: [0.85, 0.1, 0.1],
};
const FALLBACK_COLOR: Rgb = [0, 0, 0];
const HISTORY_LIMIT = 200;

interface AnnotationState {
  /** z-order: later entries draw on top. */
  annotations: AnnotationBase[];
  selectedId: string | null;
  activeTool: string;
  colors: Record<string, Rgb>;
  textStyle: TextStyle;
  /** New text clicked inside a printed box is sized and spaced to fit it. */
  fitToBoxes: boolean;
  strokeWidth: number;
  fillShapes: boolean;
  /** New signatures / images get a transparent background (see `setTransparentImages`). */
  transparentImages: boolean;
  undoStack: Batch[];
  redoStack: Batch[];
  /** Changed since the document was opened or last exported. */
  dirty: boolean;
  /** An annotation whose editor should open (e.g. Enter on a selected text box); its page's overlay opens it. */
  editRequest: string | null;

  add(annotation: AnnotationBase): void;
  replace(next: AnnotationBase): void;
  remove(id: string): void;
  /** Each of these is a single undo step. No-ops record nothing. */
  addMany(list: AnnotationBase[]): void;
  replaceMany(list: AnnotationBase[]): void;
  removeMany(ids: string[]): void;
  undo(): void;
  redo(): void;
  select(id: string | null): void;
  /** Asks the page showing annotation `id` to open its editor; `null` once handled. */
  requestEdit(id: string | null): void;
  setTool(id: string): void;
  setColor(tool: string, color: Rgb): void;
  /** Changes the style for new text and, if a text box is selected, that box too (undoable). */
  setTextStyle(patch: Partial<TextStyle>): void;
  setFitToBoxes(on: boolean): void;
  /**
   * Transparent background for new signatures / images and, if one is selected, for that one
   * too (undoable; the original image is kept, so it can be turned back off).
   */
  setTransparentImages(on: boolean): Promise<void>;
  markSaved(): void;
  reset(): void;
}

export function colorFor(colors: Record<string, Rgb>, tool: string): Rgb {
  return colors[tool] ?? DEFAULT_COLORS[tool] ?? FALLBACK_COLOR;
}

/** Applies one change to `work` in place. */
function applyInPlace(work: AnnotationBase[], from: AnnotationBase | null, to: AnnotationBase | null, at?: number) {
  if (!from && to) {
    if (at === undefined || at >= work.length) work.push(to);
    else work.splice(at, 0, to);
    return;
  }
  if (!from) return;
  const i = work.findIndex((a) => a.id === from.id);
  if (i < 0) return;
  if (to) work[i] = to;
  else work.splice(i, 1);
}

/** Applies (or, reversed, undoes) a whole batch on a single working copy. */
function applyBatch(list: AnnotationBase[], batch: Batch, reverse: boolean): AnnotationBase[] {
  const work = list.slice();
  if (reverse) {
    for (let i = batch.length - 1; i >= 0; i--) {
      const c = batch[i] as Change;
      applyInPlace(work, c.after, c.before, c.index);
    }
  } else {
    for (const c of batch) applyInPlace(work, c.before, c.after);
  }
  return work;
}

const initial = {
  annotations: [],
  selectedId: null,
  activeTool: SELECT_TOOL,
  undoStack: [],
  redoStack: [],
  dirty: false,
  editRequest: null,
};

export const useAnnotationStore = create<AnnotationState>()((set, get) => {
  const record = (batch: Batch) => {
    if (batch.length === 0) return;
    const { annotations, undoStack, selectedId } = get();
    const next = applyBatch(annotations, batch, false);
    set({
      annotations: next,
      undoStack: [...undoStack.slice(-(HISTORY_LIMIT - 1)), batch],
      redoStack: [],
      selectedId: next.some((a) => a.id === selectedId) ? selectedId : null,
      dirty: true,
    });
  };

  return {
    ...initial,
    colors: { ...DEFAULT_COLORS },
    textStyle: { font: 'helvetica', fontSize: 11, letterSpacing: 0, bold: false, italic: false },
    fitToBoxes: true,
    strokeWidth: 2,
    fillShapes: false,
    transparentImages: false,

    add(annotation) {
      record([{ before: null, after: annotation }]);
    },

    replace(next) {
      get().replaceMany([next]);
    },

    remove(id) {
      get().removeMany([id]);
    },

    addMany(list) {
      record(list.map((after) => ({ before: null, after })));
    },

    replaceMany(list) {
      const byId = new Map(get().annotations.map((a) => [a.id, a]));
      const batch: Batch = [];
      for (const next of list) {
        const before = byId.get(next.id);
        if (before && before !== next) {
          batch.push({ before, after: next });
          byId.set(next.id, next);
        }
      }
      record(batch);
    },

    removeMany(ids) {
      const work = get().annotations.slice();
      const batch: Batch = [];
      for (const id of ids) {
        const index = work.findIndex((a) => a.id === id);
        if (index < 0) continue;
        batch.push({ before: work[index] ?? null, after: null, index });
        work.splice(index, 1);
      }
      record(batch);
    },

    undo() {
      const { undoStack, redoStack, annotations, selectedId } = get();
      const batch = undoStack[undoStack.length - 1];
      if (!batch) return;
      const next = applyBatch(annotations, batch, true);
      set({
        annotations: next,
        undoStack: undoStack.slice(0, -1),
        redoStack: [...redoStack, batch],
        selectedId: next.some((a) => a.id === selectedId) ? selectedId : null,
        dirty: true,
      });
    },

    redo() {
      const { undoStack, redoStack, annotations, selectedId } = get();
      const batch = redoStack[redoStack.length - 1];
      if (!batch) return;
      const next = applyBatch(annotations, batch, false);
      set({
        annotations: next,
        undoStack: [...undoStack, batch],
        redoStack: redoStack.slice(0, -1),
        selectedId: next.some((a) => a.id === selectedId) ? selectedId : null,
        dirty: true,
      });
    },

    select(id) {
      if (get().selectedId !== id) set({ selectedId: id });
    },

    requestEdit(id) {
      if (get().editRequest !== id) set({ editRequest: id });
    },

    setTool(id) {
      set({ activeTool: id, selectedId: null });
    },

    setColor(tool, color) {
      set({ colors: { ...get().colors, [tool]: color } });
    },

    setTextStyle(patch) {
      const { textStyle, annotations, selectedId } = get();
      set({ textStyle: { ...textStyle, ...patch } });
      // Text box fields share TextStyle's names, so the patch applies as is.
      const selected = annotations.find((a) => a.id === selectedId);
      if (selected?.tool === 'textBox') get().replace({ ...selected, ...patch });
    },

    setFitToBoxes(on) {
      set({ fitToBoxes: on });
    },

    async setTransparentImages(on) {
      set({ transparentImages: on });
      const selected = get().annotations.find((a) => a.id === get().selectedId);
      if (selected?.tool !== 'imageStamp') return;
      const next = await setTransparentBackground(selected as ImageStampAnnotation, on);
      // Skip if the image was changed or removed meanwhile.
      if (next && get().annotations.includes(selected)) get().replace(next);
    },

    markSaved() {
      set({ dirty: false });
    },

    reset() {
      set({ ...initial });
    },
  };
});

onDocumentChanged(() => useAnnotationStore.getState().reset());
