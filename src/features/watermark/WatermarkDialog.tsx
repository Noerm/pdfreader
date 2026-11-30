import { useEffect, useId, useMemo, useRef, useState } from 'react';

import { findUnencodable } from '../../canvas/standardFonts';
import type { Rgb } from '../../plugins/primitives';
import { createWatermark, displayedRotation } from '../../plugins/tools/watermark';
import { useAnnotationStore } from '../../stores/annotationStore';
import { useDocumentStore } from '../../stores/documentStore';
import { newAnnotationId, pageBoxOf } from '../annotations/pageBounds';
import { fromHex, toHex } from '../viewer/Toolbar';
import { groupOf, selectedPages, useWatermarkDialog } from './watermarkDialogStore';
import './watermark.css';

const SWATCHES: { name: string; color: Rgb }[] = [
  { name: 'Grey', color: [0.5, 0.5, 0.5] },
  { name: 'Red', color: [0.8, 0.1, 0.1] },
  { name: 'Blue', color: [0.1, 0.25, 0.8] },
  { name: 'Black', color: [0, 0, 0] },
];
const OPACITY_RANGE = [5, 100] as const;
const ROTATION_RANGE = [-90, 90] as const;
const SIZE_RANGE = [1, 500] as const;

const clamp = (v: number, [min, max]: readonly [number, number]) => Math.min(max, Math.max(min, v));

/**
 * Watermark / Stamp dialog. New: pick text, look and pages, then Apply adds one linked copy per
 * page. Edit (double-click a copy): restyle that copy or its whole group, or remove it or the group.
 * The look is previewed live on the page while the dialog is open.
 */
export function WatermarkDialog() {
  const open = useWatermarkDialog((s) => s.open);
  if (!open) return null;
  return <DialogBody />;
}

function DialogBody() {
  const { look, editing, pageMode, customPages } = useWatermarkDialog();
  const dialog = useWatermarkDialog.getState();
  const meta = useDocumentStore((s) => s.meta);
  const currentPage = useDocumentStore((s) => s.currentPage);
  // Re-render when annotations change, so the group count stays right.
  useAnnotationStore((s) => s.annotations);
  const [error, setError] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();

  const pages = meta?.pages ?? [];
  const pageCount = meta?.pageCount ?? pages.length;
  const pageBounds = (p: number) => pageBoxOf(pages, p);

  useEffect(() => textRef.current?.focus(), []);

  // On the window, so Esc works even after a click on the backdrop moved focus out of the dialog.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      useWatermarkDialog.getState().close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!meta) return;
    useWatermarkDialog.getState().updatePreview({ currentPage, pageBounds: (p) => pageBoxOf(meta.pages, p) });
  }, [look, editing, currentPage, meta]);

  // Auto values resolved for the page shown, so the sliders show what Auto picked.
  const resolved = useMemo(() => {
    const page = editing?.page ?? currentPage;
    if (!pages.some((p) => p.number === page)) return null;
    const box = pageBoxOf(pages, page);
    const a = createWatermark({ ...look, text: look.text || 'X' }, page, box, { id: '', groupId: '' });
    return { fontSize: a.fontSize, rotation: displayedRotation(a.rotation, box.rotation) };
  }, [look, editing, currentPage, pages]);

  const blank = look.text.trim() === '';
  const selection = editing ? null : selectedPages(pageMode, customPages, pageCount, currentPage);
  const pageError = selection && 'error' in selection ? selection.error : null;
  const unencodable = findUnencodable(look.text);
  const groupSize = editing ? groupOf(editing).length : 0;
  const hex = toHex(look.color);
  const rotationShown = Math.round(clamp(look.rotation ?? resolved?.rotation ?? 0, ROTATION_RANGE));
  const sizeShown = Math.round(look.fontSize ?? resolved?.fontSize ?? 28);

  const run = (result: { error: string } | null) => setError(result?.error ?? null);

  const forwardWheel = (e: React.WheelEvent) => document.querySelector('.viewer-scroller')?.scrollBy(e.deltaX, e.deltaY);

  return (
    <div className="watermark-backdrop" onWheel={forwardWheel}>
      <div
        className="watermark-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onWheel={(e) => e.stopPropagation()}
      >
        <h2 id={titleId}>{editing ? 'Edit watermark / stamp' : 'Watermark / Stamp'}</h2>

        <label className="wm-field">
          <span>Text</span>
          <textarea
            ref={textRef}
            rows={2}
            value={look.text}
            placeholder="e.g. FOR BANK USE ONLY"
            onChange={(e) => dialog.setLook({ text: e.target.value })}
          />
        </label>
        {unencodable.length > 0 && (
          <p className="wm-warning" role="status">
            These characters can't be shown and will export as ?: {unencodable.join(' ')}
          </p>
        )}

        <div className="wm-field">
          <span>Style</span>
          <div className="group" role="radiogroup" aria-label="Style">
            {(['diagonal', 'stamp'] as const).map((style) => (
              <button
                key={style}
                role="radio"
                aria-checked={look.style === style}
                className={look.style === style ? 'active' : ''}
                onClick={() => dialog.setLook({ style })}
                title={style === 'diagonal' ? 'Faint text across the whole page' : 'Bordered text in the top-right corner'}
              >
                {style === 'diagonal' ? 'Diagonal' : 'Stamp'}
              </button>
            ))}
          </div>
        </div>

        <div className="wm-field">
          <span>Color</span>
          <div className="group wm-swatches">
            {SWATCHES.map(({ name, color }) => (
              <button
                key={name}
                className={`wm-swatch${toHex(color) === hex ? ' selected' : ''}`}
                style={{ background: toHex(color) }}
                aria-label={name}
                aria-pressed={toHex(color) === hex}
                title={name}
                onClick={() => dialog.setLook({ color })}
              />
            ))}
            <input
              type="color"
              aria-label="Custom color"
              title="Custom color"
              value={hex}
              onChange={(e) => dialog.setLook({ color: fromHex(e.target.value) })}
            />
          </div>
        </div>

        <label className="wm-field">
          <span>Opacity</span>
          <input
            type="range"
            min={OPACITY_RANGE[0]}
            max={OPACITY_RANGE[1]}
            step={1}
            value={Math.round(clamp(look.opacity * 100, OPACITY_RANGE))}
            onChange={(e) => dialog.setLook({ opacity: Number(e.target.value) / 100 })}
          />
          <output className="wm-value">{Math.round(look.opacity * 100)}%</output>
        </label>

        <div className="wm-field">
          <span>Rotation</span>
          <input
            type="range"
            aria-label="Rotation"
            min={ROTATION_RANGE[0]}
            max={ROTATION_RANGE[1]}
            step={1}
            disabled={look.rotation === null}
            value={rotationShown}
            onChange={(e) => dialog.setLook({ rotation: Number(e.target.value) })}
          />
          <output className="wm-value">{rotationShown}°</output>
          <label className="wm-auto">
            <input
              type="checkbox"
              checked={look.rotation === null}
              onChange={(e) => dialog.setLook({ rotation: e.target.checked ? null : rotationShown })}
            />
            Auto
          </label>
        </div>

        <div className="wm-field">
          <span>Size</span>
          <input
            type="number"
            aria-label="Size in points"
            min={SIZE_RANGE[0]}
            max={SIZE_RANGE[1]}
            step={1}
            disabled={look.fontSize === null}
            value={sizeShown}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (e.target.value.trim() !== '' && Number.isFinite(n) && n >= SIZE_RANGE[0] && n <= SIZE_RANGE[1]) {
                dialog.setLook({ fontSize: n });
              }
            }}
          />
          <span className="muted">pt</span>
          <label className="wm-auto">
            <input
              type="checkbox"
              checked={look.fontSize === null}
              onChange={(e) => dialog.setLook({ fontSize: e.target.checked ? null : sizeShown })}
            />
            Auto
          </label>
        </div>

        {!editing && (
          <div className="wm-field wm-pages">
            <span>Pages</span>
            <div className="wm-page-options" role="radiogroup" aria-label="Pages">
              <label>
                <input type="radio" name="wm-pages" checked={pageMode === 'all'} onChange={() => dialog.setPageMode('all')} />
                All ({pageCount})
              </label>
              <label>
                <input type="radio" name="wm-pages" checked={pageMode === 'current'} onChange={() => dialog.setPageMode('current')} />
                Current page {currentPage}
              </label>
              <label>
                <input type="radio" name="wm-pages" checked={pageMode === 'custom'} onChange={() => dialog.setPageMode('custom')} />
                Custom
                <input
                  type="text"
                  className="wm-custom-pages"
                  value={customPages}
                  placeholder="1-3, 7"
                  aria-label="Custom pages"
                  aria-invalid={pageError !== null}
                  onFocus={() => dialog.setPageMode('custom')}
                  onChange={(e) => dialog.setCustomPages(e.target.value)}
                />
              </label>
              {pageError && (
                <p className="wm-error" role="alert">
                  {pageError}
                </p>
              )}
            </div>
          </div>
        )}

        {error && (
          <p className="wm-error" role="alert">
            {error}
          </p>
        )}

        <div className="wm-actions">
          {editing ? (
            <>
              <button className="wm-danger" onClick={() => dialog.removeGroup()}>
                Remove from all pages
              </button>
              <button className="wm-danger" onClick={() => dialog.removeThisPage()}>
                Remove from this page
              </button>
              <span className="wm-spacer" />
              <button onClick={() => dialog.close()}>Cancel</button>
              <button
                className={groupSize > 1 ? '' : 'primary'}
                disabled={blank}
                onClick={() => run(dialog.applyToThisPage(pageBounds))}
              >
                Apply to this page
              </button>
              {groupSize > 1 && (
                <button className="primary" disabled={blank} onClick={() => run(dialog.applyToGroup(pageBounds))}>
                  Apply to all {groupSize} pages
                </button>
              )}
            </>
          ) : (
            <>
              <span className="wm-spacer" />
              <button onClick={() => dialog.close()}>Cancel</button>
              <button
                className="primary"
                disabled={blank || pageError !== null}
                onClick={() => run(dialog.apply({ pageCount, currentPage, pageBounds, newId: newAnnotationId }))}
              >
                Apply
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
