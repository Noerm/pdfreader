import { describe, expect, it } from 'vitest';

import type { AnnotationBase } from '../../plugins/types';
import { pickCandidates } from './pickRule';

const base = { page: 1, schemaVersion: 1, createdAt: 0 };
const ink = { ...base, id: 'ink', tool: 'ink' } as AnnotationBase;
const diagonal = { ...base, id: 'diag', tool: 'watermark', style: 'diagonal' } as unknown as AnnotationBase;
const stamp = { ...base, id: 'stamp', tool: 'watermark', style: 'stamp' } as unknown as AnnotationBase;
const all = [ink, diagonal, stamp];

describe('pickCandidates', () => {
  it('lets Select-mode presses and hover pass through a diagonal watermark', () => {
    expect(pickCandidates(all, { selectMode: true, selectedId: null, purpose: 'press' })).toEqual([ink, stamp]);
  });

  it('still offers a diagonal watermark to double-click', () => {
    expect(pickCandidates(all, { selectMode: true, selectedId: null, purpose: 'open' })).toEqual(all);
  });

  it('keeps stamps pressable', () => {
    expect(pickCandidates([stamp], { selectMode: true, selectedId: null, purpose: 'press' })).toEqual([stamp]);
  });

  it('offers only the selected annotation when a drawing tool is active', () => {
    expect(pickCandidates(all, { selectMode: false, selectedId: 'stamp', purpose: 'press' })).toEqual([stamp]);
    expect(pickCandidates(all, { selectMode: false, selectedId: null, purpose: 'press' })).toEqual([]);
    expect(pickCandidates(all, { selectMode: false, selectedId: 'diag', purpose: 'press' })).toEqual([]);
  });

  it("offers a tool's own annotations when it can edit them", () => {
    const text = { ...base, id: 'text', tool: 'textBox' } as AnnotationBase;
    const list = [ink, text, stamp];
    expect(pickCandidates(list, { selectMode: false, selectedId: null, purpose: 'press', ownTool: 'textBox' })).toEqual([
      text,
    ]);
    expect(
      pickCandidates(list, { selectMode: false, selectedId: 'stamp', purpose: 'press', ownTool: 'textBox' }),
    ).toEqual([text, stamp]);
  });
});
