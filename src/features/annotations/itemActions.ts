/**
 * Actions on added items (annotations) shared by the right-click menu, the bar above a selected
 * item and the keyboard: copy, paste, duplicate, delete and align to page. Each change is one
 * undo step.
 */

import { cssToPdfPoint, createPageTransform, pdfRectToCss, type PdfRect, type PageTransform } from '../../canvas/coords';
import { defaultRegistry } from '../../plugins';
import type { AnnotationBase } from '../../plugins/types';
import { useAnnotationStore } from '../../stores/annotationStore';
import { useDocumentStore } from '../../stores/documentStore';
import { newAnnotationId } from './pageBounds';

/** How far a pasted or duplicated copy is moved from the original, in points. */
export const PASTE_OFFSET_PT = 12;

export type Alignment = 'left' | 'centre' | 'right' | 'top' | 'middle' | 'bottom';

/** The last copied item. In memory only: it is not on the system clipboard. */
let clipboard: AnnotationBase | null = null;

export const hasCopiedItem = () => clipboard !== null;

function find(id: string): AnnotationBase | undefined {
  return useAnnotationStore.getState().annotations.find((a) => a.id === id);
}

/** The page's displayed geometry (rotation included), at 1 CSS px per point. */
function pageView(page: number): PageTransform | null {
  const info = useDocumentStore.getState().meta?.pages.find((p) => p.number === page);
  if (!info) return null;
  return createPageTransform({ viewBox: info.cropBox, rotation: info.rotation }, 1);
}

/**
 * The (dx, dy) in PDF points that moves `bounds` to `where` on the page as displayed: "left" is
 * the left edge on screen, also on a rotated page.
 */
export function alignOffset(bounds: PdfRect, t: PageTransform, where: Alignment): { dx: number; dy: number } {
  const item = pdfRectToCss(t, bounds);
  let x = 0;
  let y = 0;
  if (where === 'left') x = -item.left;
  if (where === 'centre') x = (t.cssWidth - item.width) / 2 - item.left;
  if (where === 'right') x = t.cssWidth - item.width - item.left;
  if (where === 'top') y = -item.top;
  if (where === 'middle') y = (t.cssHeight - item.height) / 2 - item.top;
  if (where === 'bottom') y = t.cssHeight - item.height - item.top;
  return toPdfOffset(t, x, y);
}

/** A CSS offset on page view `t` as a PDF (dx, dy). */
function toPdfOffset(t: PageTransform, x: number, y: number): { dx: number; dy: number } {
  const from = cssToPdfPoint(t, 0, 0);
  const to = cssToPdfPoint(t, x, y);
  return { dx: to.x - from.x, dy: to.y - from.y };
}

/**
 * A new copy of `a` on `page`, moved by the paste offset down and right on screen, or another
 * diagonal if that would push it off the page. `t` is the page at 1 CSS px per point. Tools that
 * can't move keep the position.
 */
export function placedCopy(a: AnnotationBase, page: number, t: PageTransform | null): AnnotationBase {
  const copy = { ...a, id: newAnnotationId(), page, createdAt: Date.now() };
  const tool = defaultRegistry.get(a.tool);
  if (!tool?.translate || !t) return copy;
  const item = pdfRectToCss(t, tool.bounds(a));
  const fits = (x: number, y: number) =>
    item.left + x >= 0 &&
    item.top + y >= 0 &&
    item.left + item.width + x <= t.cssWidth &&
    item.top + item.height + y <= t.cssHeight;
  const step = PASTE_OFFSET_PT;
  const options = [
    [step, step],
    [-step, -step],
    [step, -step],
    [-step, step],
  ] as const;
  const [x, y] = options.find(([x, y]) => fits(x, y)) ?? [0, 0];
  const { dx, dy } = toPdfOffset(t, x, y);
  return { ...tool.translate(copy, dx, dy), id: copy.id, page, createdAt: copy.createdAt };
}

export function copyItem(id: string): void {
  const a = find(id);
  if (a) clipboard = structuredClone(a);
}

/** Pastes the copied item onto `page` (selected afterwards). Returns false if nothing was copied. */
export function pasteItem(page: number): boolean {
  if (!clipboard) return false;
  const view = pageView(page);
  const copy = placedCopy(clipboard, page, view);
  const store = useAnnotationStore.getState();
  store.add(copy);
  store.select(copy.id);
  // Pasting again cascades instead of stacking on the same spot.
  clipboard = structuredClone(copy);
  return true;
}

export function duplicateItem(id: string): void {
  const a = find(id);
  if (!a) return;
  const view = pageView(a.page);
  const copy = placedCopy(a, a.page, view);
  const store = useAnnotationStore.getState();
  store.add(copy);
  store.select(copy.id);
}

export function deleteItem(id: string): void {
  useAnnotationStore.getState().remove(id);
}

export function alignItem(id: string, where: Alignment): void {
  const a = find(id);
  const tool = a && defaultRegistry.get(a.tool);
  const view = a && pageView(a.page);
  if (!a || !tool?.translate || !view) return;
  const { dx, dy } = alignOffset(tool.bounds(a), view, where);
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return;
  useAnnotationStore.getState().replace(tool.translate(a, dx, dy));
}

/** Whether `a` can be moved (and so aligned). */
export const canMove = (a: AnnotationBase) => defaultRegistry.get(a.tool)?.translate !== undefined;
