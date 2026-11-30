import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react';

import { autoScrollStep, findGap, insertionBarX, type Gap } from './gridGap';
import { useOrganizer } from './organizerStore';
import { PageThumb } from './PageThumb';

/** Pointer travel before a press becomes a drag. */
const DRAG_THRESHOLD = 5;
/** Half the CSS grid gap, so the insertion bar sits between tiles. */
const HALF_GAP = 6;

/**
 * The page grid: file-manager style selection and dragging one page or the whole selection
 * as one block.
 *
 * Dragging uses pointer events rather than HTML5 drag-and-drop: with Tauri's native file drop
 * enabled (needed to drop PDFs onto the window), WebView2 on Windows does not deliver HTML5
 * drag events to the page. OS file drags never produce pointer events, so they can't trigger
 * a reorder either.
 */
export function PageGrid() {
  const pages = useOrganizer((s) => s.pages);
  const files = useOrganizer((s) => s.files);
  const selected = useOrganizer((s) => s.selected);
  const fileById = useMemo(() => new Map(files.map((f) => [f.docId, f])), [files]);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ count: number; x: number; y: number } | null>(null);
  const [gap, setGap] = useState<Gap | null>(null);
  /** The click that ends a drag must not change the selection. */
  const suppressClick = useRef(false);
  /** Ends the drag in progress (if any); called on unmount. */
  const abortDrag = useRef<(() => void) | null>(null);

  useEffect(() => () => abortDrag.current?.(), []);

  const onTileClick = useCallback((id: string, e: MouseEvent) => {
    e.stopPropagation();
    if (suppressClick.current) return;
    useOrganizer.getState().click(id, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
  }, []);

  const onBackgroundClick = (e: MouseEvent) => {
    if (suppressClick.current || e.ctrlKey || e.metaKey || e.shiftKey) return;
    useOrganizer.getState().clearSelection();
  };

  const onTilePointerDown = useCallback((id: string, down: PointerEvent) => {
    if (down.button !== 0) return;
    abortDrag.current?.();
    suppressClick.current = false;
    const pointerId = down.pointerId;
    const start = { x: down.clientX, y: down.clientY };
    let pointer = start;
    let dragging = false;
    let moved = false;
    let raf = 0;
    let current: Gap | null = null;

    const updateGap = () => {
      const scroller = scrollerRef.current;
      const inner = innerRef.current;
      if (!scroller || !inner) return;
      const view = scroller.getBoundingClientRect();
      // Released well outside the grid: no gap, the drop is cancelled.
      const outside =
        pointer.x < view.left || pointer.x > view.right || pointer.y < view.top - 40 || pointer.y > view.bottom + 40;
      let next: Gap | null = null;
      if (!outside) {
        const base = inner.getBoundingClientRect();
        const rects = Array.from(inner.querySelectorAll<HTMLElement>('[data-tile-id]'), (el) => {
          const r = el.getBoundingClientRect();
          return { left: r.left - base.left, top: r.top - base.top, right: r.right - base.left, bottom: r.bottom - base.top };
        });
        next = findGap(rects, pointer.x - base.left, pointer.y - base.top);
      }
      const same =
        next === current ||
        (next !== null && current !== null && next.index === current.index && next.x === current.x && next.side === current.side && next.top === current.top);
      current = next;
      if (!same) setGap(next);
    };

    const tick = () => {
      const scroller = scrollerRef.current;
      let scrolled = false;
      if (scroller) {
        const view = scroller.getBoundingClientRect();
        const inBand = pointer.x >= view.left && pointer.x <= view.right;
        const step = inBand ? autoScrollStep(pointer.y, view.top, view.bottom) : 0;
        if (step !== 0) {
          const before = scroller.scrollTop;
          scroller.scrollTop += step;
          scrolled = scroller.scrollTop !== before;
        }
      }
      if (moved || scrolled) updateGap();
      moved = false;
      raf = requestAnimationFrame(tick);
    };

    const onMove = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      pointer = { x: e.clientX, y: e.clientY };
      if (!dragging) {
        if (Math.hypot(pointer.x - start.x, pointer.y - start.y) < DRAG_THRESHOLD) return;
        dragging = true;
        const org = useOrganizer.getState();
        // Dragging an unselected tile drags just that tile.
        if (!org.selected.has(id)) org.click(id, { ctrl: false, shift: false });
        setDrag({ count: useOrganizer.getState().selected.size, ...pointer });
        raf = requestAnimationFrame(tick);
      }
      moved = true;
      if (ghostRef.current) ghostRef.current.style.transform = `translate(${pointer.x}px, ${pointer.y}px)`;
    };

    const finish = (commit: boolean) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      abortDrag.current = null;
      cancelAnimationFrame(raf);
      if (!dragging) return;
      suppressClick.current = true;
      setDrag(null);
      setGap(null);
      if (commit && current) useOrganizer.getState().move(current.index);
    };
    const onUp = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (dragging) updateGap();
      finish(true);
    };
    const onCancel = () => finish(false);
    const onKey = (e: KeyboardEvent) => {
      if (!dragging || e.key !== 'Escape') return;
      // Esc cancels the drag only; it must not also clear the selection.
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    abortDrag.current = onCancel;
  }, []);

  return (
    <div ref={scrollerRef} className={`org-grid${drag ? ' dragging' : ''}`}>
      <div
        ref={innerRef}
        className="org-grid-inner"
        role="listbox"
        aria-multiselectable="true"
        aria-label="Pages"
        onClick={onBackgroundClick}
      >
        {pages.map((p) => (
          <PageThumb
            key={p.id}
            page={p}
            file={fileById.get(p.docId)}
            selected={selected.has(p.id)}
            onClick={onTileClick}
            onPointerDown={onTilePointerDown}
          />
        ))}
        {gap && (
          <div
            className="org-insert"
            aria-hidden="true"
            style={{ left: insertionBarX(gap, HALF_GAP), top: gap.top, height: gap.bottom - gap.top }}
          />
        )}
      </div>
      {drag && (
        <div
          ref={ghostRef}
          className="org-drag-ghost"
          aria-hidden="true"
          style={{ transform: `translate(${drag.x}px, ${drag.y}px)` }}
        >
          {drag.count === 1 ? '1 page' : `${drag.count} pages`}
        </div>
      )}
    </div>
  );
}
