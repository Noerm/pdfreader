import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  backingStoreSize,
  canvasTransformForPdf,
  clientToPdf,
  createPageTransform,
  pdfRectToCss,
  type PdfPoint,
  type PdfRect,
  type PageTransform,
} from '../../canvas/coords';
import type { PageInfo } from '../../ipc/types';
import type { ToolRegistry } from '../../plugins/registry';
import type { WatermarkAnnotation } from '../../plugins/tools/watermark';
import type {
  AnnotationBase,
  EditorTool,
  ResizeHandle,
  TextEditorLook,
  ToolContext,
  ToolPointerEvent,
  ToolSession,
} from '../../plugins/types';
import { colorFor, SELECT_TOOL, useAnnotationStore } from '../../stores/annotationStore';
import { useWatermarkDialog } from '../watermark/watermarkDialogStore';
import { findPrintedBox } from './findPrintedBox';
import { InlineTextEditor } from './InlineTextEditor';
import { ItemBar, ItemMenu } from './ItemMenu';
import { newAnnotationId, pageBounds } from './pageBounds';
import { pickImageFile } from './pickImage';
import { pickCandidates, type PickPurpose } from './pickRule';

interface Props {
  page: PageInfo;
  /** CSS px per PDF point. */
  scale: number;
  dpr: number;
  registry: ToolRegistry;
}

interface EditorRequest {
  rect: PdfRect;
  initial: string;
  look: TextEditorLook;
  /** Where the text cursor starts in `initial`. */
  caret: number;
  resolve(text: string | null): void;
}

const DEFAULT_LOOK: TextEditorLook = {
  font: 'helvetica',
  fontSize: 11,
  lineHeight: 1.2,
  letterSpacing: 0,
  bold: false,
  italic: false,
  color: [0, 0, 0],
};
const NO_PREVIEW: readonly WatermarkAnnotation[] = [];
/** Hit-test slop, in CSS px. */
const HIT_TOLERANCE_PX = 4;
/** Pointer travel (CSS px) before a press on an annotation becomes a drag. */
const DRAG_THRESHOLD_PX = 3;
/** Resize handle square size, and how far from its centre it can be grabbed (CSS px). */
const HANDLE_PX = 8;
const HANDLE_HIT_PX = 6;

/** What a press landed on: an annotation's body, or one of the selected annotation's handles. */
interface Grab {
  a: AnnotationBase;
  tool: EditorTool;
  point: PdfPoint;
  handle?: ResizeHandle;
}

/**
 * Per-page host for the plugin tools: converts pointer events to PDF points, runs the active
 * tool's session, draws committed annotations + the live preview, and handles select/move/edit.
 *
 * In Select mode the overlay itself is click-through, so text selection and the PDF's own form
 * fields keep working; annotation picking listens on the page in the capture phase instead.
 */
export const AnnotationOverlay = memo(function AnnotationOverlay({ page, scale, dpr, registry }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const session = useRef<ToolSession | null>(null);

  const allAnnotations = useAnnotationStore((s) => s.annotations);
  const selectedId = useAnnotationStore((s) => s.selectedId);
  const activeTool = useAnnotationStore((s) => s.activeTool);
  const editRequest = useAnnotationStore((s) => s.editRequest);

  const [preview, setPreview] = useState<AnnotationBase | null>(null);
  const [dragged, setDragged] = useState<AnnotationBase | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorRequest | null>(null);
  // Set synchronously, so the click that opened an editor can't open a second one (e.g. its dblclick).
  const editing = useRef(false);
  /** Right-click / ⋯ menu: viewport position and the item it is for. */
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [redrawTick, setRedrawTick] = useState(0);

  const transform: PageTransform = useMemo(
    () => createPageTransform({ viewBox: page.cropBox, rotation: page.rotation }, scale),
    [page.cropBox, page.rotation, scale],
  );
  // Read through a ref so `ctx` (and with it the active tool session) survives zooming.
  const transformRef = useRef(transform);
  transformRef.current = transform;
  const annotations = useMemo(
    () => allAnnotations.filter((a) => a.page === page.number),
    [allAnnotations, page.number],
  );
  // The watermark dialog's live preview for this page; an edited copy's preview replaces it.
  const allWatermarkPreview = useWatermarkDialog((s) => s.preview);
  // Shared empty result, so pages without a preview copy keep stable draw-effect deps and
  // don't redraw on every slider tick.
  const watermarkPreview = useMemo(() => {
    const mine = allWatermarkPreview.filter((a) => a.page === page.number);
    return mine.length ? mine : NO_PREVIEW;
  }, [allWatermarkPreview, page.number]);

  const ctx: ToolContext = useMemo(
    () => ({
      get style() {
        const s = useAnnotationStore.getState();
        return {
          color: colorFor(s.colors, s.activeTool),
          strokeWidth: s.strokeWidth,
          ...s.textStyle,
          opacity: 1,
          fillShapes: s.fillShapes,
          transparentImages: s.transparentImages,
        };
      },
      newId: newAnnotationId,
      pageBounds: () => pageBounds({ cropBox: page.cropBox }),
      setPreview,
      commit: (annotation, opts) => {
        const store = useAnnotationStore.getState();
        store.add(annotation);
        if (opts?.select) store.select(annotation.id);
      },
      editText: (_page, rect, initial, look, caret) =>
        new Promise((resolve) =>
          setEditor({ rect, initial, look: look ?? DEFAULT_LOOK, caret: caret ?? initial.length, resolve }),
        ),
      pickImage: pickImageFile,
      findBox: (_page, point) => {
        if (!useAnnotationStore.getState().fitToBoxes) return null;
        const canvas = root.current?.parentElement?.querySelector<HTMLCanvasElement>('.page-canvas canvas');
        return canvas ? findPrintedBox(canvas, transformRef.current, point) : null;
      },
    }),
    [page.cropBox],
  );

  // Activate the current tool for this page.
  useEffect(() => {
    const tool = activeTool === SELECT_TOOL ? undefined : registry.get(activeTool);
    session.current = tool ? tool.activate(ctx) : null;
    return () => {
      session.current?.onCancel?.();
      session.current?.dispose?.();
      session.current = null;
      setPreview(null);
    };
  }, [activeTool, registry, ctx]);

  const toToolEvent = (e: PointerEvent | React.PointerEvent): ToolPointerEvent => {
    const rect = root.current!.getBoundingClientRect();
    return {
      page: page.number,
      point: clientToPdf(e.clientX, e.clientY, rect, transform),
      pressure: e.pressure || 0.5,
      pointerType: e.pointerType === 'pen' || e.pointerType === 'touch' ? e.pointerType : 'mouse',
      shiftKey: e.shiftKey,
      altKey: e.altKey,
      timeStamp: e.timeStamp,
    };
  };

  /** Opens `a`'s own editor (text cursor at `at`, if given) and applies the result as one undo step. */
  const openEditor = (a: AnnotationBase, tool: EditorTool, at?: PdfPoint) => {
    if (!tool.edit || editing.current) return;
    editing.current = true;
    setEditingId(a.id);
    void tool
      .edit(a, ctx, at)
      .then((result) => {
        const store = useAnnotationStore.getState();
        if (result === 'delete') store.remove(a.id);
        else if (result) store.replace(result);
      })
      .finally(() => {
        editing.current = false;
        setEditingId(null);
      });
  };

  /** How `a` is edited from the bar or menu, or undefined if it can't be. */
  const editActionFor = (a: AnnotationBase): (() => void) | undefined => {
    if (a.tool === 'watermark') {
      return () => useWatermarkDialog.getState().openEdit(a as WatermarkAnnotation, page.rotation);
    }
    const tool = registry.get(a.tool);
    return tool?.edit ? () => openEditor(a, tool) : undefined;
  };

  const closeMenu = useCallback(() => setMenu(null), []);

  // Enter / F2 on a selected annotation (see App.tsx): the page showing it opens its editor.
  useEffect(() => {
    if (!editRequest) return;
    const a = annotations.find((x) => x.id === editRequest);
    const tool = a && registry.get(a.tool);
    if (!a || !tool) return;
    useAnnotationStore.getState().requestEdit(null);
    openEditor(a, tool);
    // openEditor only reads refs, ctx and stable setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editRequest, annotations, registry]);

  // Pick, drag-move, resize and edit annotations, plus the hover cursor. Capture phase
  // on the page, so it runs before the text/form layers (and the active tool) and only swallows
  // events that grab an annotation. In Select mode any annotation can be grabbed; with a drawing
  // tool only the selected one, so e.g. a just-typed text box can be adjusted straight away, plus
  // the tool's own annotations if it can edit them (the Text tool clicks into existing text).
  // A click without dragging edits text: with the Text tool, or on an already selected box in Select
  // mode; double-click edits in Select mode too. Diagonal watermarks are only reachable by
  // double-click (see pickRule.ts).
  useEffect(() => {
    const pageEl = root.current?.parentElement;
    if (!pageEl) return;
    const selectMode = activeTool === SELECT_TOOL;
    const ownTool = !selectMode && registry.get(activeTool)?.edit ? activeTool : undefined;

    const pick = (e: MouseEvent, purpose: PickPurpose): Grab | null => {
      const point = toToolEvent(e as PointerEvent).point;
      const selected = annotations.find((a) => a.id === selectedId);
      const selectedTool = selected && registry.get(selected.tool);
      if (selected && selectedTool?.resize && selectedTool.resizeHandles) {
        const reach = HANDLE_HIT_PX / scale;
        for (const handle of selectedTool.resizeHandles(selected)) {
          if (Math.abs(point.x - handle.point.x) <= reach && Math.abs(point.y - handle.point.y) <= reach) {
            return { a: selected, tool: selectedTool, point, handle };
          }
        }
      }
      const tolerance = HIT_TOLERANCE_PX / scale;
      const candidates = pickCandidates(annotations, { selectMode, selectedId, purpose, ownTool });
      for (let i = candidates.length - 1; i >= 0; i--) {
        const a = candidates[i]!;
        const tool = registry.get(a.tool);
        if (tool?.hitTest(a, point, tolerance)) return { a, tool, point };
      }
      return null;
    };

    const setCursor = (cursor: string | null) => {
      if (cursor) {
        pageEl.style.cursor = cursor;
        pageEl.dataset.cursorOverride = '';
      } else {
        pageEl.style.cursor = '';
        delete pageEl.dataset.cursorOverride;
      }
    };
    const cursorFor = (grab: Grab | null) =>
      grab?.handle?.cursor ?? (grab?.tool.translate ? 'move' : selectMode && grab ? 'pointer' : null);

    const onHover = (e: PointerEvent) => {
      if (e.buttons === 0 && !editor) setCursor(cursorFor(pick(e, 'press')));
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || editor || editing.current) return;
      if ((e.target as Element | null)?.closest?.('.item-bar')) return;
      const found = pick(e, 'press');
      const store = useAnnotationStore.getState();
      if (!found) {
        store.select(null);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const wasSelected = store.selectedId === found.a.id;
      store.select(found.a.id);
      const { handle, tool } = found;
      if (handle ? !tool.resize : !tool.translate) return;

      const startX = e.clientX;
      const startY = e.clientY;
      let moved: AnnotationBase | null = null;
      const onMove = (ev: PointerEvent) => {
        if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
        const p = toToolEvent(ev).point;
        const dx = p.x - found.point.x;
        const dy = p.y - found.point.y;
        moved = handle ? tool.resize!(found.a, handle.id, dx, dy) : tool.translate!(found.a, dx, dy);
        setDragged(moved);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        setDragged(null);
        if (moved) useAnnotationStore.getState().replace(moved);
        else if (!handle && (found.a.tool === activeTool || (selectMode && wasSelected))) {
          openEditor(found.a, tool, found.point);
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    };

    const onDoubleClick = (e: MouseEvent) => {
      if (editing.current) return; // its first click already opened the editor
      const found = pick(e, 'open');
      if (found?.a.tool === 'watermark') {
        e.preventDefault();
        e.stopPropagation();
        setCursor(null);
        useWatermarkDialog.getState().openEdit(found.a as WatermarkAnnotation, page.rotation);
        return;
      }
      if (!found?.tool.edit) return;
      e.preventDefault();
      e.stopPropagation();
      setCursor(null);
      openEditor(found.a, found.tool, found.point);
    };

    // Right-click on an added item: select it and show its menu. Elsewhere the normal menu shows.
    const onContextMenu = (e: MouseEvent) => {
      if (editor || editing.current) return;
      const point = toToolEvent(e as PointerEvent).point;
      const tolerance = HIT_TOLERANCE_PX / scale;
      const candidates = pickCandidates(annotations, { selectMode: true, selectedId, purpose: 'press' });
      const hit = [...candidates].reverse().find((a) => registry.get(a.tool)?.hitTest(a, point, tolerance));
      if (!hit) return;
      e.preventDefault();
      e.stopPropagation();
      useAnnotationStore.getState().select(hit.id);
      setMenu({ x: e.clientX, y: e.clientY, id: hit.id });
    };

    pageEl.addEventListener('contextmenu', onContextMenu, true);
    pageEl.addEventListener('pointermove', onHover);
    pageEl.addEventListener('pointerdown', onPointerDown, true);
    pageEl.addEventListener('dblclick', onDoubleClick, true);
    return () => {
      setCursor(null);
      pageEl.removeEventListener('contextmenu', onContextMenu, true);
      pageEl.removeEventListener('pointermove', onHover);
      pageEl.removeEventListener('pointerdown', onPointerDown, true);
      pageEl.removeEventListener('dblclick', onDoubleClick, true);
    };
    // toToolEvent only depends on transform/page, both covered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTool, annotations, selectedId, registry, scale, transform, ctx, editor]);

  // Draw committed annotations, the live preview and the selection outline.
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const store = backingStoreSize(transform.cssWidth, transform.cssHeight, dpr);
    if (el.width !== store.width || el.height !== store.height) {
      el.width = store.width;
      el.height = store.height;
    }
    const g = el.getContext('2d');
    if (!g) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, el.width, el.height);
    g.setTransform(...canvasTransformForPdf(transform, store.effectiveDpr));

    const view = { scale, requestRedraw: () => setRedrawTick((t) => t + 1) };
    const draw = (a: AnnotationBase) => registry.get(a.tool)?.render(g, a, view);
    for (const a of annotations) {
      if (a.id === editingId || watermarkPreview.some((p) => p.id === a.id)) continue;
      draw(dragged?.id === a.id ? dragged : a);
    }
    for (const a of watermarkPreview) draw(a);
    if (preview) draw(preview);

    const selected = annotations.find((a) => a.id === selectedId);
    const tool = selected && registry.get(selected.tool);
    if (selected && tool && selected.id !== editingId) {
      // Outline what is drawn: the drag in progress, or the watermark dialog's preview of this copy.
      const shown = watermarkPreview.find((p) => p.id === selected.id) ?? (dragged?.id === selected.id ? dragged : selected);
      const pad = 3 / scale;
      g.save();
      g.setLineDash([4 / scale, 3 / scale]);
      g.lineWidth = 1 / scale;
      g.strokeStyle = '#1a73e8';
      const outline = tool.outline?.(shown, pad);
      if (outline && outline.length > 1) {
        // The exact shape (e.g. a rotated stamp), not its axis-aligned box.
        g.beginPath();
        outline.forEach((p, i) => (i === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y)));
        g.closePath();
        g.stroke();
      } else {
        const b = tool.bounds(shown);
        g.strokeRect(b.x - pad, b.y - pad, b.width + 2 * pad, b.height + 2 * pad);
      }
      if (tool.resize && tool.resizeHandles) {
        const size = HANDLE_PX / scale;
        g.setLineDash([]);
        g.fillStyle = '#fff';
        for (const { point } of tool.resizeHandles(shown)) {
          g.fillRect(point.x - size / 2, point.y - size / 2, size, size);
          g.strokeRect(point.x - size / 2, point.y - size / 2, size, size);
        }
      }
      g.restore();
    }
  }, [annotations, watermarkPreview, preview, dragged, selectedId, editingId, transform, dpr, scale, registry, redrawTick]);

  // Release the backing store on unmount (virtualization).
  useEffect(() => {
    const el = canvas.current;
    return () => {
      if (el) el.width = el.height = 0;
    };
  }, []);

  const tool = activeTool === SELECT_TOOL ? undefined : registry.get(activeTool);
  const editorCss = editor && pdfRectToCss(transform, editor.rect);

  // The bar above the selected item, while it isn't being dragged or edited.
  const selected = annotations.find((a) => a.id === selectedId);
  const selectedTool = selected && registry.get(selected.tool);
  const barFor = selected && selectedTool && !dragged && !editor && editingId === null ? selected : null;
  const barCss = barFor && selectedTool ? pdfRectToCss(transform, selectedTool.bounds(barFor)) : null;
  const menuItem = menu && annotations.find((a) => a.id === menu.id);

  return (
    <div
      ref={root}
      className="annotation-overlay"
      style={{ pointerEvents: tool ? 'auto' : 'none', cursor: tool?.meta.cursor }}
      onPointerDown={(e) => {
        if (!session.current || e.button !== 0 || editor || editing.current) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        session.current.onPointerDown?.(toToolEvent(e));
      }}
      onPointerMove={(e) => session.current?.onPointerMove?.(toToolEvent(e))}
      onPointerUp={(e) => session.current?.onPointerUp?.(toToolEvent(e))}
      onPointerCancel={() => session.current?.onCancel?.()}
    >
      <canvas ref={canvas} className="annotation-canvas" />
      {barFor && barCss && (
        <ItemBar
          box={barCss}
          item={barFor}
          onEdit={editActionFor(barFor)}
          onMore={(x, y) => setMenu({ x, y, id: barFor.id })}
        />
      )}
      {menu && menuItem && (
        <ItemMenu
          x={menu.x}
          y={menu.y}
          item={menuItem}
          onEdit={editActionFor(menuItem)}
          onClose={closeMenu}
        />
      )}
      {editor && editorCss && (
        <InlineTextEditor
          left={editorCss.left}
          top={editorCss.top}
          width={editorCss.width}
          scale={scale}
          look={editor.look}
          initial={editor.initial}
          caret={editor.caret}
          onDone={(text) => {
            setEditor(null);
            editor.resolve(text);
          }}
        />
      )}
    </div>
  );
});
