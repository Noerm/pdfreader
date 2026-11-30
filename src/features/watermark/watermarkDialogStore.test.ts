import { beforeEach, describe, expect, it } from 'vitest';

import type { PdfRect } from '../../canvas/coords';
import type { WatermarkAnnotation } from '../../plugins/tools/watermark';
import { useAnnotationStore } from '../../stores/annotationStore';
import { useWatermarkDialog } from './watermarkDialogStore';

const A4: PdfRect = { x: 0, y: 0, width: 595, height: 842 };
const bounds = () => A4;

function ctx(pageCount = 3, currentPage = 1) {
  let n = 0;
  return { pageCount, currentPage, pageBounds: bounds, newId: () => `id${++n}` };
}

const annotations = () => useAnnotationStore.getState().annotations as WatermarkAnnotation[];
const dialog = useWatermarkDialog.getState;

describe('watermark dialog store', () => {
  beforeEach(() => {
    useAnnotationStore.getState().reset();
    dialog().close();
  });

  it('applies to all pages as one group and one undo step', () => {
    dialog().openNew();
    dialog().setLook({ text: 'FOR BANK USE ONLY' });
    expect(dialog().apply(ctx())).toBeNull();

    const list = annotations();
    expect(list.map((a) => a.page)).toEqual([1, 2, 3]);
    expect(new Set(list.map((a) => a.groupId)).size).toBe(1);
    expect(new Set(list.map((a) => a.id)).size).toBe(3);
    expect(list.every((a) => a.tool === 'watermark' && a.style === 'diagonal')).toBe(true);
    expect(dialog().open).toBe(false);
    expect(dialog().preview).toEqual([]);

    useAnnotationStore.getState().undo();
    expect(annotations()).toEqual([]);
  });

  it('applies to a custom page selection', () => {
    dialog().openNew();
    dialog().setLook({ text: 'HRMS', style: 'stamp' });
    useWatermarkDialog.setState({ pageMode: 'custom', customPages: '2-3' });
    expect(dialog().apply(ctx(5))).toBeNull();
    expect(annotations().map((a) => a.page)).toEqual([2, 3]);
  });

  it('applies to the current page only', () => {
    dialog().openNew();
    dialog().setLook({ text: 'X' });
    useWatermarkDialog.setState({ pageMode: 'current' });
    expect(dialog().apply(ctx(5, 4))).toBeNull();
    expect(annotations().map((a) => a.page)).toEqual([4]);
  });

  it('refuses blank text or a bad page selection and adds nothing', () => {
    dialog().openNew();
    dialog().setLook({ text: '   ' });
    expect(dialog().apply(ctx())).toEqual({ error: 'Type the watermark text' });

    dialog().setLook({ text: 'OK' });
    useWatermarkDialog.setState({ pageMode: 'custom', customPages: '2-9' });
    expect(dialog().apply(ctx())).toEqual({ error: 'Pages must be between 1 and 3' });

    expect(annotations()).toEqual([]);
    expect(useAnnotationStore.getState().undoStack).toHaveLength(0);
    expect(dialog().open).toBe(true);
  });

  it('switching style resets color and opacity to that style', () => {
    dialog().openNew();
    dialog().setLook({ style: 'stamp' });
    expect(dialog().look).toMatchObject({ color: [0.8, 0.1, 0.1], opacity: 0.85 });
    dialog().setLook({ opacity: 0.5 });
    dialog().setLook({ style: 'diagonal' });
    expect(dialog().look).toMatchObject({ color: [0.5, 0.5, 0.5], opacity: 0.2 });
  });

  /** Two groups: A on pages 1-3 (stamps), B on page 1 (diagonal). */
  function twoGroups() {
    dialog().openNew();
    dialog().setLook({ text: 'A', style: 'stamp' });
    dialog().apply({ ...ctx(), newId: idsFrom('a') });
    dialog().openNew();
    dialog().setLook({ text: 'B' });
    useWatermarkDialog.setState({ pageMode: 'current' });
    dialog().apply({ ...ctx(), newId: idsFrom('b') });
    const groupA = annotations().filter((a) => a.text === 'A');
    const groupB = annotations().filter((a) => a.text === 'B');
    return { groupA, groupB };
  }

  function idsFrom(prefix: string) {
    let n = 0;
    return () => `${prefix}${++n}`;
  }

  it('applyToGroup with Auto keeps each page its own angle and size', () => {
    const landscape: PdfRect = { x: 0, y: 0, width: 842, height: 595 };
    const mixed = (p: number) => (p === 2 ? landscape : A4);
    dialog().openNew();
    dialog().setLook({ text: 'FOR BANK USE ONLY' });
    dialog().apply({ ...ctx(), pageBounds: mixed });
    const [p1, p2] = annotations();
    expect(p1!.rotation).not.toBeCloseTo(p2!.rotation, 1);

    dialog().openEdit(p1!);
    expect(dialog().look).toMatchObject({ rotation: null, fontSize: null });
    dialog().setLook({ opacity: 0.4 });
    expect(dialog().applyToGroup(mixed)).toBeNull();
    const [q1, q2, q3] = annotations();
    expect(q1!.rotation).toBeCloseTo(p1!.rotation, 9);
    expect(q2!.rotation).toBeCloseTo(p2!.rotation, 9);
    expect(q3!.rotation).toBeCloseTo(p1!.rotation, 9);
    expect(q2!.opacity).toBe(0.4);
  });

  it('Apply to this page keeps a dragged diagonal where it is', () => {
    dialog().openNew();
    dialog().setLook({ text: 'DRAFT' });
    useWatermarkDialog.setState({ pageMode: 'current' });
    dialog().apply(ctx());
    const moved = { ...annotations()[0]!, cx: 150, cy: 600 };
    useAnnotationStore.getState().replace(moved);
    dialog().openEdit(moved);
    dialog().setLook({ text: 'COPY' });
    expect(dialog().applyToThisPage(bounds)).toBeNull();
    expect(annotations()[0]).toMatchObject({ text: 'COPY', cx: 150, cy: 600 });
  });

  it('switching a stamp to diagonal in edit mode gives the auto angle', () => {
    dialog().openNew();
    dialog().setLook({ text: 'PAID', style: 'stamp' });
    useWatermarkDialog.setState({ pageMode: 'current' });
    dialog().apply(ctx());
    const copy = annotations()[0]!;
    dialog().openEdit(copy);
    dialog().setLook({ rotation: 20, fontSize: 40 });
    dialog().setLook({ style: 'diagonal' });
    expect(dialog().look).toMatchObject({ rotation: null, fontSize: null });
    dialog().applyToThisPage(bounds);
    const after = annotations()[0]!;
    expect(after.style).toBe('diagonal');
    expect(Math.abs(after.rotation - 54.75)).toBeLessThanOrEqual(0.01);
    expect(after).toMatchObject({ autoRotation: true, autoSize: true, cx: 297.5, cy: 421 });
  });

  it('opens edit mode prefilled from the copy', () => {
    const { groupA } = twoGroups();
    dialog().openEdit(groupA[1]!);
    expect(dialog().open).toBe(true);
    expect(dialog().editing?.id).toBe(groupA[1]!.id);
    expect(dialog().look).toEqual({
      style: 'stamp',
      text: 'A',
      color: groupA[1]!.color,
      opacity: groupA[1]!.opacity,
      // Created with Auto, so the dialog reopens with Auto on.
      rotation: null,
      fontSize: null,
    });
  });

  it('edit mode shows the angle as displayed on a rotated page', () => {
    const rotated = () => ({ ...A4, rotation: 90 });
    dialog().openNew();
    dialog().setLook({ text: 'R', style: 'stamp', rotation: 12 });
    dialog().apply({ ...ctx(1), pageBounds: rotated });
    const [copy] = annotations();
    expect(copy!.rotation).toBeCloseTo(102, 9);
    dialog().openEdit(copy!, 90);
    expect(dialog().look.rotation).toBeCloseTo(12, 9);
  });

  it('applyToGroup restyles every copy of the group only, as one undo step', () => {
    const { groupA, groupB } = twoGroups();
    // Move one stamp so we can check it keeps its own position.
    const moved = { ...groupA[1]!, cx: 100, cy: 120 };
    useAnnotationStore.getState().replace(moved);
    const before = annotations();

    dialog().openEdit(moved);
    dialog().setLook({ color: [0.1, 0.25, 0.8] });
    expect(dialog().applyToGroup(bounds)).toBeNull();

    const after = annotations();
    for (const a of after.filter((x) => x.groupId === groupA[0]!.groupId)) {
      expect(a.color).toEqual([0.1, 0.25, 0.8]);
    }
    const movedAfter = after.find((a) => a.id === moved.id)!;
    expect([movedAfter.cx, movedAfter.cy]).toEqual([100, 120]);
    const otherA = after.find((a) => a.id === groupA[0]!.id)!;
    expect([otherA.cx, otherA.cy]).toEqual([groupA[0]!.cx, groupA[0]!.cy]);
    expect(after.find((a) => a.id === groupB[0]!.id)).toEqual(groupB[0]);
    expect(dialog().open).toBe(false);

    useAnnotationStore.getState().undo();
    expect(annotations()).toEqual(before);
  });

  it('applyToThisPage changes only the edited copy', () => {
    const { groupA } = twoGroups();
    const before = annotations();
    dialog().openEdit(groupA[0]!);
    dialog().setLook({ text: 'CHANGED' });
    expect(dialog().applyToThisPage(bounds)).toBeNull();

    const after = annotations();
    expect(after.find((a) => a.id === groupA[0]!.id)!.text).toBe('CHANGED');
    expect(after.filter((a) => a.text === 'CHANGED')).toHaveLength(1);
    expect(after.filter((a) => a.id !== groupA[0]!.id)).toEqual(before.filter((a) => a.id !== groupA[0]!.id));
    useAnnotationStore.getState().undo();
    expect(annotations()).toEqual(before);
  });

  it('removeGroup removes every copy of the group only, as one undo step', () => {
    const { groupA, groupB } = twoGroups();
    const before = annotations();
    dialog().openEdit(groupA[2]!);
    dialog().removeGroup();

    expect(annotations()).toEqual(groupB);
    expect(dialog().open).toBe(false);
    useAnnotationStore.getState().undo();
    expect(annotations()).toEqual(before);
  });

  it('removeThisPage removes only the edited copy, as one undo step', () => {
    const { groupA } = twoGroups();
    const before = annotations();
    dialog().openEdit(groupA[1]!);
    dialog().removeThisPage();

    expect(annotations()).toEqual(before.filter((a) => a.id !== groupA[1]!.id));
    expect(dialog().open).toBe(false);
    expect(useAnnotationStore.getState().undoStack.length).toBeGreaterThan(0);
    useAnnotationStore.getState().undo();
    expect(annotations()).toEqual(before);
  });

  it('builds the preview from the look and clears it on close', () => {
    dialog().openNew();
    dialog().setLook({ text: 'DRAFT' });
    dialog().updatePreview({ currentPage: 2, pageBounds: bounds });
    expect(dialog().preview).toHaveLength(1);
    expect(dialog().preview[0]).toMatchObject({ page: 2, text: 'DRAFT' });
    dialog().close();
    expect(dialog().preview).toEqual([]);
  });

  it('previews the edited copy in edit mode', () => {
    const { groupA } = twoGroups();
    dialog().openEdit(groupA[1]!);
    dialog().setLook({ color: [0, 0, 0] });
    dialog().updatePreview({ currentPage: 1, pageBounds: bounds });
    expect(dialog().preview).toHaveLength(1);
    expect(dialog().preview[0]).toMatchObject({ id: groupA[1]!.id, page: 2, color: [0, 0, 0] });
  });
});
