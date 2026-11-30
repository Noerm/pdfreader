import { beforeEach, describe, expect, it } from 'vitest';

import type { AnnotationBase } from '../plugins/types';
import { useAnnotationStore } from './annotationStore';

const note = (id: string, text: string) =>
  ({ id, tool: 'textBox', page: 1, schemaVersion: 1, createdAt: 0, text }) as AnnotationBase & { text: string };

describe('annotation store history', () => {
  beforeEach(() => useAnnotationStore.getState().reset());

  it('undoes and redoes add, edit and delete in order', () => {
    const s = useAnnotationStore.getState;
    s().add(note('a', 'one'));
    s().replace(note('a', 'two'));
    s().add(note('b', 'other'));
    s().remove('a');
    expect(s().annotations.map((a) => a.id)).toEqual(['b']);

    s().undo(); // restore a ("two")
    expect(s().annotations.find((a) => a.id === 'a')).toMatchObject({ text: 'two' });
    s().undo(); // remove b
    s().undo(); // back to "one"
    expect(s().annotations).toEqual([note('a', 'one')]);

    s().redo();
    s().redo();
    expect(s().annotations.map((a) => a.id)).toEqual(['a', 'b']);
    expect(s().dirty).toBe(true);
  });

  it('clears redo after a new change and drops the selection of removed items', () => {
    const s = useAnnotationStore.getState;
    s().add(note('a', 'x'));
    s().select('a');
    s().undo();
    expect(s().selectedId).toBeNull();
    s().add(note('c', 'y'));
    expect(s().redoStack).toHaveLength(0);
  });
});

describe('annotation store batches', () => {
  beforeEach(() => useAnnotationStore.getState().reset());

  it('addMany undo is one step', () => {
    const s = useAnnotationStore.getState;
    s().addMany([note('a1', 'x'), note('a2', 'y'), note('a3', 'z')]);
    expect(s().undoStack).toHaveLength(1);
    s().undo();
    expect(s().annotations).toEqual([]);
    s().redo();
    expect(s().annotations.map((a) => a.id)).toEqual(['a1', 'a2', 'a3']);
  });

  it('replaceMany and removeMany are single steps', () => {
    const s = useAnnotationStore.getState;
    s().addMany([note('a1', 'x'), note('a2', 'y'), note('a3', 'z')]);
    s().replaceMany([note('a1', 'X2'), note('a3', 'Z2')]);
    s().undo();
    expect(s().annotations.map((a) => (a as AnnotationBase & { text: string }).text)).toEqual(['x', 'y', 'z']);
    s().removeMany(['a1', 'a3']);
    expect(s().annotations.map((a) => a.id)).toEqual(['a2']);
    s().undo();
    expect(s().annotations.map((a) => a.id)).toEqual(['a1', 'a2', 'a3']);
    s().redo();
    expect(s().annotations.map((a) => a.id)).toEqual(['a2']);
  });

  it('empty or no-op batch records nothing', () => {
    const s = useAnnotationStore.getState;
    s().addMany([]);
    s().removeMany(['missing']);
    s().replaceMany([note('missing', 'x')]);
    expect(s().undoStack).toHaveLength(0);
    expect(s().dirty).toBe(false);
  });
});
