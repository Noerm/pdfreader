import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

import { ipc } from '../../ipc/commands';
import type { Compression, MergeResult } from '../../ipc/types';
import { useDocumentStore } from '../../stores/documentStore';
import { useOrganizer } from './organizerStore';
import { PageGrid } from './PageGrid';
import { formatSavedNotice } from './savedNotice';
import { releaseThumbnails } from './thumbnails';
import './organizer.css';

const COMPRESSION: { value: Compression; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'lossless', label: 'Lossless (no quality change)' },
  { value: 'normal', label: 'Normal (smaller images)' },
  { value: 'strong', label: 'Strong (smallest, lower image quality)' },
];

/** Typing into a form field must never trigger organizer shortcuts. */
function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}

function useOrganizerKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.altKey) return;
      const org = useOrganizer.getState();
      const key = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        const action =
          key === 'a' ? org.selectAll : key === 'z' ? (e.shiftKey ? org.redo : org.undo) : key === 'y' ? org.redo : null;
        if (action) {
          e.preventDefault();
          action();
        }
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        org.deleteSelected();
      } else if (e.key === 'Escape') {
        org.clearSelection();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The Merge / Organize screen, shown in place of the viewer while open. */
export function Organizer() {
  const files = useOrganizer((s) => s.files);
  const pages = useOrganizer((s) => s.pages);
  const selectedCount = useOrganizer((s) => s.selected.size);
  const canUndo = useOrganizer((s) => s.undoStack.length > 0);
  const canRedo = useOrganizer((s) => s.redoStack.length > 0);
  const compression = useOrganizer((s) => s.compression);
  const storeError = useOrganizer((s) => s.error);
  const org = useOrganizer.getState();

  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<MergeResult | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  /**
   * The saved result whose backend document this screen still owns (null once it was opened in
   * the editor or discarded). A ref, so a save that finishes late never acts on a stale copy.
   */
  const ownedResult = useRef<MergeResult | null>(null);
  const unmounted = useRef(false);
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      discardOwnedResult();
    };
  }, []);

  useOrganizerKeys();

  const pageCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of pages) counts.set(p.docId, (counts.get(p.docId) ?? 0) + 1);
    return counts;
  }, [pages]);
  const chips = files.filter((f) => (pageCounts.get(f.docId) ?? 0) > 0);

  /** A saved result's document is open in the backend; close it unless it was opened in the editor. */
  const closeResultDocument = (r: MergeResult) => void ipc.closeDocument(r.opened.docId).catch(() => {});
  function discardOwnedResult() {
    const r = ownedResult.current;
    ownedResult.current = null;
    if (r) closeResultDocument(r);
  }

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const merged = await ipc.mergeDocuments({
        pages: useOrganizer.getState().pages.map(({ docId, page }) => ({ docId, page })),
        compression: useOrganizer.getState().compression,
      });
      if (!merged) return;
      // Closed while saving: nobody can open this result any more.
      if (unmounted.current) return closeResultDocument(merged);
      discardOwnedResult();
      ownedResult.current = merged;
      setResult(merged);
    } catch (e) {
      if (!unmounted.current) setSaveError(errorMessage(e));
    } finally {
      if (!unmounted.current) setSaving(false);
    }
  };

  const allDocIds = () => useOrganizer.getState().files.map((f) => f.docId);

  const close = async () => {
    discardOwnedResult();
    await releaseThumbnails(allDocIds());
    await useOrganizer.getState().close(useDocumentStore.getState().meta?.docId);
  };

  const openInEditor = async () => {
    const r = ownedResult.current;
    if (!r) return;
    // The viewer owns it from now on: never discard it.
    ownedResult.current = null;
    await releaseThumbnails(allDocIds());
    await useOrganizer.getState().close(r.opened.docId);
    await useDocumentStore.getState().load(r.opened);
  };

  const error = saveError ?? storeError;

  return (
    <div className="organizer">
      <header className="toolbar org-header">
        <div className="toolbar-row org-header-row">
          <button onClick={() => void org.pickFiles()} title="Add PDF files">
            Add files…
          </button>
          <div className="org-chips" aria-label="Files">
            {chips.map((f) => (
              <span
                key={f.docId}
                className="org-chip"
                style={{ '--file-color': `var(--org-file-${f.colorIndex % 8})` } as CSSProperties}
                title={f.name}
              >
                <span className="org-chip-name">{f.name}</span>
                <span className="muted">{pageCounts.get(f.docId)}</span>
                <button
                  className="org-chip-remove"
                  onClick={() => org.removeFileById(f.docId)}
                  aria-label={`Remove ${f.name}`}
                  title={`Remove all pages of ${f.name}`}
                >
                  ✕
                </button>
              </span>
            ))}
          </div>
          <div className="group">
            <button onClick={org.undo} disabled={!canUndo} title="Undo (Ctrl+Z)">
              Undo
            </button>
            <button onClick={org.redo} disabled={!canRedo} title="Redo (Ctrl+Y)">
              Redo
            </button>
          </div>
          <button onClick={org.deleteSelected} disabled={selectedCount === 0} title="Delete selected pages (Delete)">
            Delete selected
          </button>
          <label className="field" title="How much to shrink the saved file">
            Compression
            <select value={compression} onChange={(e) => org.setCompression(e.target.value as Compression)}>
              {COMPRESSION.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <button
            className="primary"
            onClick={() => void save()}
            disabled={pages.length === 0 || saving}
            title="Save the pages in this order as a new PDF"
          >
            {saving ? 'Saving…' : 'Save as…'}
          </button>
          <button onClick={() => void close()} disabled={saving} title="Close Merge / Organize">
            Close
          </button>
        </div>
      </header>

      {error && (
        <div className="banner banner-error" role="alert">
          {/* One line per problem, e.g. each file that couldn't be opened. */}
          <div className="org-error">{error}</div>
          <button
            onClick={() => {
              setSaveError(null);
              useOrganizer.setState({ error: null });
            }}
          >
            Dismiss
          </button>
        </div>
      )}
      {result && !error && (
        <div className="banner banner-info org-saved" role="status">
          <div>
            <div>{formatSavedNotice(result)}</div>
            {result.warnings.length > 0 && (
              <ul className="org-warnings">
                {result.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </div>
          <div className="group">
            <button onClick={() => void openInEditor()} disabled={saving}>
              Open in editor
            </button>
            <button
              disabled={saving}
              onClick={() => {
                discardOwnedResult();
                setResult(null);
              }}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {pages.length === 0 ? (
        <div className="empty-state org-empty">
          <p>Add PDF files to merge</p>
          <button className="primary" onClick={() => void org.pickFiles()}>
            Add files…
          </button>
          <p className="muted">or drop them here</p>
        </div>
      ) : (
        <>
          <div className="org-status muted">
            {pages.length} {pages.length === 1 ? 'page' : 'pages'}
            {selectedCount > 0 && ` · ${selectedCount} selected`} · Click, Ctrl+click or Shift+click to select; drag to
            move; Delete to remove.
          </div>
          <PageGrid />
        </>
      )}
    </div>
  );
}
