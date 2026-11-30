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
