import { describe, expect, it } from 'vitest';

import { movePages, removeFile, removePages, selectClick, type PageRef } from './arrange';

const pages: PageRef[] = [0, 1, 2, 3, 4, 5].map((i) => ({
  id: `p${i}`,
  docId: i < 3 ? 'a' : 'b',
  page: (i % 3) + 1,
}));
const ids = (p: PageRef[]) => p.map((x) => x.id).join(',');
const set = (...s: string[]) => new Set(s);

describe('movePages', () => {
  it('moves one page to the front', () => {
    expect(ids(movePages(pages, set('p4'), 0))).toBe('p4,p0,p1,p2,p3,p5');
  });
  it('moves a scattered group to the end as one block', () => {
    expect(ids(movePages(pages, set('p1', 'p4'), 6))).toBe('p0,p2,p3,p5,p1,p4');
  });
  it('moves a scattered group to a middle gap', () => {
    expect(ids(movePages(pages, set('p1', 'p4'), 3))).toBe('p0,p2,p1,p4,p3,p5');
  });
  it('is unchanged when dropped inside its own block', () => {
    expect(ids(movePages(pages, set('p2', 'p3'), 3))).toBe(ids(pages));
  });
  it('is unchanged when dropped on its own position', () => {
    expect(ids(movePages(pages, set('p2'), 2))).toBe(ids(pages));
  });
  it('is unchanged for an empty set', () => {
    expect(ids(movePages(pages, set(), 3))).toBe(ids(pages));
  });
});

describe('removePages / removeFile', () => {
  it('removes the given ids', () => {
    expect(ids(removePages(pages, set('p0', 'p5')))).toBe('p1,p2,p3,p4');
  });
  it('removes every page of a file', () => {
    expect(ids(removeFile(pages, 'a'))).toBe('p3,p4,p5');
  });
});

describe('selectClick', () => {
  const none = new Set<string>();
  it('plain click selects only the page and anchors', () => {
    const r = selectClick(pages, set('p0', 'p1'), 'p0', 'p3', { ctrl: false, shift: false });
    expect([...r.selected]).toEqual(['p3']);
    expect(r.anchor).toBe('p3');
  });
  it('ctrl toggles', () => {
    const on = selectClick(pages, set('p0'), 'p0', 'p2', { ctrl: true, shift: false });
    expect([...on.selected].sort()).toEqual(['p0', 'p2']);
    expect(on.anchor).toBe('p2');
    const off = selectClick(pages, on.selected, on.anchor, 'p0', { ctrl: true, shift: false });
    expect([...off.selected]).toEqual(['p2']);
  });
  it('shift selects the range, replacing the selection', () => {
    const r = selectClick(pages, set('p5'), 'p1', 'p3', { ctrl: false, shift: true });
    expect([...r.selected].sort()).toEqual(['p1', 'p2', 'p3']);
    expect(r.anchor).toBe('p1');
  });
  it('shift from a higher anchor to a lower id', () => {
    const r = selectClick(pages, none, 'p4', 'p2', { ctrl: false, shift: true });
    expect([...r.selected].sort()).toEqual(['p2', 'p3', 'p4']);
    expect(r.anchor).toBe('p4');
  });
  it('ctrl+shift adds the range', () => {
    const r = selectClick(pages, set('p5'), 'p0', 'p1', { ctrl: true, shift: true });
    expect([...r.selected].sort()).toEqual(['p0', 'p1', 'p5']);
  });
  it('shift without an anchor acts as a plain click', () => {
    const r = selectClick(pages, set('p0'), null, 'p2', { ctrl: false, shift: true });
    expect([...r.selected]).toEqual(['p2']);
    expect(r.anchor).toBe('p2');
  });
});
