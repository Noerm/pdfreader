export interface PageRef {
  id: string;
  docId: string;
  page: number;
}

export interface OrgFile {
  docId: string;
  name: string;
  pageCount: number;
  colorIndex: number;
}

/**
 * Moves the selected pages, in their current relative order, as one block to the
 * gap `insertIndex` (0..length) of the ORIGINAL list.
 */
export function movePages(pages: PageRef[], ids: ReadonlySet<string>, insertIndex: number): PageRef[] {
  if (ids.size === 0) return pages;
  const moved = pages.filter((p) => ids.has(p.id));
  if (moved.length === 0) return pages;
  const gap = Math.max(0, Math.min(insertIndex, pages.length));
  const before = pages.slice(0, gap).filter((p) => ids.has(p.id)).length;
  const rest = pages.filter((p) => !ids.has(p.id));
  const at = gap - before;
  return [...rest.slice(0, at), ...moved, ...rest.slice(at)];
}

export function removePages(pages: PageRef[], ids: ReadonlySet<string>): PageRef[] {
  return pages.filter((p) => !ids.has(p.id));
}

export function removeFile(pages: PageRef[], docId: string): PageRef[] {
  return pages.filter((p) => p.docId !== docId);
}

export function selectClick(
  order: PageRef[],
  selected: ReadonlySet<string>,
  anchor: string | null,
  id: string,
  mods: { ctrl: boolean; shift: boolean },
): { selected: Set<string>; anchor: string | null } {
  if (mods.shift && anchor !== null) {
    const a = order.findIndex((p) => p.id === anchor);
    const b = order.findIndex((p) => p.id === id);
    if (a >= 0 && b >= 0) {
      const range = order.slice(Math.min(a, b), Math.max(a, b) + 1).map((p) => p.id);
      return { selected: new Set([...(mods.ctrl ? selected : []), ...range]), anchor };
    }
  }
  if (mods.ctrl) {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    return { selected: next, anchor: id };
  }
  return { selected: new Set([id]), anchor: id };
}
