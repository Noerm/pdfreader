import { useEffect } from 'react';

import { useAnnotationStore } from '../../stores/annotationStore';
import { useDocumentStore } from '../../stores/documentStore';
import { formatMb } from '../organizer/savedNotice';
import { useCompress, type CompressLevel } from './compressStore';
import { estimateLabel, formatCompressNotice } from './notice';
import './compress.css';

const LEVELS: { value: CompressLevel; label: string; detail: string }[] = [
  {
    value: 'lossless',
    label: 'Lossless',
    detail: 'Removes waste and unused font characters, and compresses uncompressed data. Pages look exactly the same.',
  },
  {
    value: 'normal',
    label: 'Normal',
    detail: 'Also re-saves large photos and scans at 150 DPI. Good for sharing and email.',
  },
  {
    value: 'strong',
    label: 'Strong',
    detail: 'Re-saves images at 100 DPI and lower quality. Smallest file; images look softer.',
  },
];

/** Compress PDF: one file in, a smaller copy out. Shown in place of the viewer. */
export function CompressTool() {
  const file = useCompress((s) => s.file);
  const ownsFile = useCompress((s) => s.ownsFile);
  const level = useCompress((s) => s.level);
  const estimates = useCompress((s) => s.estimates);
  const saving = useCompress((s) => s.saving);
  const result = useCompress((s) => s.result);
  const error = useCompress((s) => s.error);
  const store = useCompress.getState();

  // Unsaved work in the editor that a compressed copy of the viewer's document would not include.
  const viewerDocId = useDocumentStore((s) => s.meta?.docId);
  const editorDirty = useAnnotationStore((s) => s.dirty);
  const isViewerDoc = file !== null && !ownsFile && file.docId === viewerDocId;
  const editorHasDocument = viewerDocId !== undefined;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !useCompress.getState().saving) useCompress.getState().close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="tool-screen">
      <header className="toolbar">
        <div className="toolbar-row">
          <button onClick={store.close} disabled={saving} title="Back to all tools (Esc)">
            ← Tools
          </button>
          <div className="toolbar-title">Compress PDF</div>
        </div>
      </header>

      {error && (
        <div className="banner banner-error" role="alert">
          {error}
          <button onClick={store.dismissError}>Dismiss</button>
        </div>
      )}
      {result && !error && (
        <div className="banner banner-info compress-saved" role="status">
          <div>
            <div>{formatCompressNotice(result)}</div>
            {result.warnings.length > 0 && (
              <ul className="compress-warnings">
                {result.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </div>
          <div className="group">
            <button
              onClick={() => void store.openInEditor()}
              disabled={saving}
              title={editorHasDocument ? 'Replaces the document open in the editor' : undefined}
            >
              {editorDirty && editorHasDocument ? 'Open in editor (discard unsaved edits)' : 'Open in editor'}
            </button>
            <button onClick={store.dismissResult} disabled={saving}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      <main className="tool-body">
        {file === null ? (
          <div className="empty-state">
            <p>Choose a PDF to make it smaller</p>
            <button className="primary" onClick={() => void store.pickFile()}>
              Choose PDF…
            </button>
            <p className="muted">or drop one onto this window</p>
          </div>
        ) : (
          <div className="compress-panel">
            <section className="compress-file" aria-label="File to compress">
              <div className="compress-file-name" title={file.fileName}>
                {file.fileName}
              </div>
              <div className="muted">
                {file.pageCount} {file.pageCount === 1 ? 'page' : 'pages'} · {formatMb(file.fileSizeBytes)} MB
              </div>
              <button onClick={() => void store.pickFile()} disabled={saving}>
                Choose another…
              </button>
            </section>

            {file.encrypted && (
              <p className="compress-note compress-note-error">
                This PDF is password-protected, so it can't be compressed. Remove the protection in the app that
                created it first.
              </p>
            )}
            {isViewerDoc && editorDirty && (
              <p className="compress-note">
                Your unsaved edits (text, highlights, stamps) are not included. To keep them, use Save as… in the
                editor first, then compress that file.
              </p>
            )}

            <fieldset className="compress-levels" disabled={saving}>
              <legend>Compression</legend>
              {LEVELS.map((l) => {
                const estimate = estimateLabel(file.fileSizeBytes, estimates[l.value]);
                return (
                  <label key={l.value} className={`compress-level${level === l.value ? ' selected' : ''}`}>
                    <input
                      type="radio"
                      name="compress-level"
                      value={l.value}
                      checked={level === l.value}
                      onChange={() => store.setLevel(l.value)}
                    />
                    <span>
                      <span className="compress-level-label">{l.label}</span>
                      <span className="muted compress-level-detail">{l.detail}</span>
                    </span>
                    {!file.encrypted && (
                      <span className="compress-estimate" aria-live="polite">
                        {estimate ? (
                          <>
                            <span className="compress-estimate-size">{estimate.size}</span>
                            <span className="muted">{estimate.change}</span>
                          </>
                        ) : (
                          <span className="muted">Estimating…</span>
                        )}
                      </span>
                    )}
                  </label>
                );
              })}
            </fieldset>

            <p className="muted">
              Sizes are measured by compressing in memory, so the saved file will be the same size or very close. The
              original file is never changed. Bookmarks, links and form fields are kept.
            </p>

            <button
              className="primary compress-save"
              onClick={() => void store.save()}
              disabled={saving || file.encrypted}
            >
              {saving ? 'Compressing…' : 'Save as…'}
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
