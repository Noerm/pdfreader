import { create } from 'zustand';

import type { AnnotationBase } from '../plugins/types';
import type { Rgb, StandardFont } from '../plugins/primitives';
import { onDocumentChanged } from './documentStore';

/** One undoable step: `before` → `after` for a single annotation (null = absent). */
interface Change {
  before: AnnotationBase | null;
  after: AnnotationBase | null;
}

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
  undoStack: Change[];
  redoStack: Change[];
  /** Changed since the document was opened or last exported. */
  dirty: boolean;

  add(annotation: AnnotationBase): void;
  replace(next: AnnotationBase): void;
  remove(id: string): void;
  undo(): void;
  redo(): void;
  select(id: string | null): void;
  setTool(id: string): void;
  setColor(tool: string, color: Rgb): void;
  /** Changes the style for new text and, if a text box is selected, that box too (undoable). */
  setTextStyle(patch: Partial<TextStyle>): void;
  setFitToBoxes(on: boolean): void;
  markSaved(): void;
  reset(): void;
}

export function colorFor(colors: Record<string, Rgb>, tool: string): Rgb {
  return colors[tool] ?? DEFAULT_COLORS[tool] ?? FALLBACK_COLOR;
}

function applyChange(list: AnnotationBase[], from: AnnotationBase | null, to: AnnotationBase | null): AnnotationBase[] {
  if (!from && to) return [...list, to];
  if (from && !to) return list.filter((a) => a.id !== from.id);
  if (from && to) return list.map((a) => (a.id === from.id ? to : a));
  return list;
}

const initial = {
  annotations: [],
  selectedId: null,
  activeTool: SELECT_TOOL,
  undoStack: [],
  redoStack: [],
  dirty: false,
};

export const useAnnotationStore = create<AnnotationState>()((set, get) => {
  const record = (change: Change) => {
    const { annotations, undoStack } = get();
    set({
      annotations: applyChange(annotations, change.before, change.after),
      undoStack: [...undoStack.slice(-(HISTORY_LIMIT - 1)), change],
      redoStack: [],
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

    add(annotation) {
      record({ before: null, after: annotation });
    },

    replace(next) {
      const before = get().annotations.find((a) => a.id === next.id);
      if (before && before !== next) record({ before, after: next });
    },

    remove(id) {
      const before = get().annotations.find((a) => a.id === id);
      if (!before) return;
      record({ before, after: null });
      if (get().selectedId === id) set({ selectedId: null });
    },

    undo() {
      const { undoStack, redoStack, annotations, selectedId } = get();
      const change = undoStack[undoStack.length - 1];
      if (!change) return;
      const next = applyChange(annotations, change.after, change.before);
      set({
        annotations: next,
        undoStack: undoStack.slice(0, -1),
        redoStack: [...redoStack, change],
        selectedId: next.some((a) => a.id === selectedId) ? selectedId : null,
        dirty: true,
      });
    },

    redo() {
      const { undoStack, redoStack, annotations, selectedId } = get();
      const change = redoStack[redoStack.length - 1];
      if (!change) return;
      const next = applyChange(annotations, change.before, change.after);
      set({
        annotations: next,
        undoStack: [...undoStack, change],
        redoStack: redoStack.slice(0, -1),
        selectedId: next.some((a) => a.id === selectedId) ? selectedId : null,
        dirty: true,
      });
    },

    select(id) {
      if (get().selectedId !== id) set({ selectedId: id });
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

    markSaved() {
      set({ dirty: false });
    },

    reset() {
      set({ ...initial });
    },
  };
});

onDocumentChanged(() => useAnnotationStore.getState().reset());
