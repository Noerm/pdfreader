import { create } from 'zustand';

import {
  createWatermark,
  DIAGONAL_DEFAULTS,
  displayedRotation,
  restyleWatermark,
  STAMP_DEFAULTS,
  type WatermarkAnnotation,
  type WatermarkLook,
  type WatermarkPage,
  type WatermarkStyle,
} from '../../plugins/tools/watermark';
import { useAnnotationStore } from '../../stores/annotationStore';
import { onDocumentChanged } from '../../stores/documentStore';
import { parsePageSelection, type PageSelectionResult } from './pageSelection';

export type PageMode = 'all' | 'current' | 'custom';

export const BLANK_TEXT_ERROR = 'Type the watermark text';

/** A page's crop box and /Rotate. */
type PageBounds = (page: number) => WatermarkPage;

export interface ApplyContext {
  pageCount: number;
  currentPage: number;
  pageBounds: PageBounds;
  newId(): string;
}

type ActionResult = { error: string } | null;

interface WatermarkDialogState {
  open: boolean;
  /** Set when editing: the double-clicked copy. */
  editing: WatermarkAnnotation | null;
  look: WatermarkLook;
  pageMode: PageMode;
  customPages: string;
  /** Annotations drawn on the live layer while the dialog is open. */
  preview: WatermarkAnnotation[];
  openNew(): void;
  /** `pageRotation`: the copy's page /Rotate, so the look shows angles as displayed. */
  openEdit(a: WatermarkAnnotation, pageRotation?: number): void;
  close(): void;
  /** Switching `style` also resets color and opacity to that style's defaults, and rotation/size to Auto. */
  setLook(patch: Partial<WatermarkLook>): void;
  setPageMode(mode: PageMode): void;
  setCustomPages(input: string): void;
  /** Rebuilds `preview` from the look: the current page when new, the edited copy when editing. */
  updatePreview(ctx: { currentPage: number; pageBounds: PageBounds }): void;
  /** New mode: one copy per chosen page, sharing a fresh groupId, as one undo step. */
  apply(ctx: ApplyContext): ActionResult;
  /** Edit mode: restyle only the edited copy. */
  applyToThisPage(pageBounds: PageBounds): ActionResult;
  /** Edit mode: restyle every copy in the edited copy's group, as one undo step. */
  applyToGroup(pageBounds: PageBounds): ActionResult;
  /** Edit mode: remove every copy in the group, as one undo step. */
  removeGroup(): void;
  /** Edit mode: remove only the edited copy, as one undo step. */
  removeThisPage(): void;
}

const styleDefaults = (style: WatermarkStyle) => (style === 'stamp' ? STAMP_DEFAULTS : DIAGONAL_DEFAULTS);

const newLook = (): WatermarkLook => ({
  style: 'diagonal',
  text: '',
  color: [...DIAGONAL_DEFAULTS.color],
  opacity: DIAGONAL_DEFAULTS.opacity,
  rotation: null,
  fontSize: null,
});

const closed = {
  open: false,
  editing: null,
  preview: [] as WatermarkAnnotation[],
};

/** Pages the new-mode Pages field selects, or why it can't. */
export function selectedPages(
  mode: PageMode,
  customPages: string,
  pageCount: number,
  currentPage: number,
): PageSelectionResult {
  if (mode === 'all') return { pages: Array.from({ length: pageCount }, (_, i) => i + 1) };
  if (mode === 'current') return { pages: [currentPage] };
  return parsePageSelection(customPages, pageCount);
}

/** Every copy in `a`'s group, in their current state. */
export function groupOf(a: WatermarkAnnotation): WatermarkAnnotation[] {
  return useAnnotationStore
    .getState()
    .annotations.filter((x): x is WatermarkAnnotation => x.tool === 'watermark' && (x as WatermarkAnnotation).groupId === a.groupId);
}

export const useWatermarkDialog = create<WatermarkDialogState>()((set, get) => {
  /** The edited copy as it is now in the annotation store. */
  const current = (): WatermarkAnnotation | null => {
    const { editing } = get();
    if (!editing) return null;
    return groupOf(editing).find((a) => a.id === editing.id) ?? null;
  };
  const textError = (): ActionResult => (get().look.text.trim() === '' ? { error: BLANK_TEXT_ERROR } : null);

  return {
    ...closed,
    look: newLook(),
    pageMode: 'all',
    customPages: '',

    openNew() {
      set({ ...closed, open: true, look: newLook(), pageMode: 'all', customPages: '' });
    },

    openEdit(a, pageRotation = 0) {
      set({
        ...closed,
        open: true,
        editing: a,
        look: {
          style: a.style,
          text: a.text,
          color: [...a.color],
          opacity: a.opacity,
          rotation: a.autoRotation ? null : displayedRotation(a.rotation, pageRotation),
          fontSize: a.autoSize ? null : a.fontSize,
        },
      });
    },

    close() {
      set({ ...closed });
    },

    setLook(patch) {
      const { look } = get();
      const next = { ...look, ...patch };
      if (patch.style && patch.style !== look.style) {
        const d = styleDefaults(patch.style);
        next.color = patch.color ?? [...d.color];
        next.opacity = patch.opacity ?? d.opacity;
        // The other style's angle and size make no sense here: back to Auto.
        next.rotation = patch.rotation !== undefined ? patch.rotation : null;
        next.fontSize = patch.fontSize !== undefined ? patch.fontSize : null;
      }
      set({ look: next });
    },

    setPageMode(pageMode) {
      set({ pageMode });
    },

    setCustomPages(customPages) {
      set({ customPages });
    },

    updatePreview({ currentPage, pageBounds }) {
      const { open, look } = get();
      if (!open || look.text.trim() === '') {
        if (get().preview.length) set({ preview: [] });
        return;
      }
      const edited = current();
      if (get().editing) {
        set({ preview: edited ? [restyleWatermark(edited, look, pageBounds(edited.page))] : [] });
      } else {
        set({ preview: [createWatermark(look, currentPage, pageBounds(currentPage), { id: 'preview', groupId: 'preview' })] });
      }
    },

    apply({ pageCount, currentPage, pageBounds, newId }) {
      const blank = textError();
      if (blank) return blank;
      const { look, pageMode, customPages } = get();
      const selection = selectedPages(pageMode, customPages, pageCount, currentPage);
      if ('error' in selection) return selection;
      const groupId = newId();
      useAnnotationStore
        .getState()
        .addMany(selection.pages.map((p) => createWatermark(look, p, pageBounds(p), { id: newId(), groupId })));
      get().close();
      return null;
    },

    applyToThisPage(pageBounds) {
      const blank = textError();
      if (blank) return blank;
      const edited = current();
      if (edited) useAnnotationStore.getState().replaceMany([restyleWatermark(edited, get().look, pageBounds(edited.page))]);
      get().close();
      return null;
    },

    applyToGroup(pageBounds) {
      const blank = textError();
      if (blank) return blank;
      const { editing, look } = get();
      if (editing) {
        useAnnotationStore.getState().replaceMany(groupOf(editing).map((a) => restyleWatermark(a, look, pageBounds(a.page))));
      }
      get().close();
      return null;
    },

    removeGroup() {
      const { editing } = get();
      if (editing) useAnnotationStore.getState().removeMany(groupOf(editing).map((a) => a.id));
      get().close();
    },

    removeThisPage() {
      const edited = current();
      if (edited) useAnnotationStore.getState().removeMany([edited.id]);
      get().close();
    },
  };
});

onDocumentChanged(() => useWatermarkDialog.getState().close());
