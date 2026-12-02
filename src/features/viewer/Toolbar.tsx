import { defaultRegistry } from '../../plugins';
import type { Rgb, StandardFont } from '../../plugins/primitives';
import type { TextBoxAnnotation } from '../../plugins/tools/textBox';
import { colorFor, SELECT_TOOL, useAnnotationStore } from '../../stores/annotationStore';
import { useAppMode } from '../../stores/appModeStore';
import { useDocumentStore } from '../../stores/documentStore';
import { saveAs } from '../export/saveAs';
import { useOrganizer } from '../organizer/organizerStore';
import { useWatermarkDialog } from '../watermark/watermarkDialogStore';
import { fitWidthZoom, MAX_ZOOM, MIN_ZOOM } from './layout';

const STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 24];
const FONT_SIZE_RANGE = [4, 72] as const;
const SPACING_RANGE = [-2, 50] as const;

/** Tools with their own launcher (e.g. the watermark dialog) stay out of the tool row. */
const TOOL_ROW = defaultRegistry.list().filter((t) => t.meta.inToolbar !== false);

/** Parses a number field; null while the user is mid-typing or out of range. */
function parseField(value: string, [min, max]: readonly [number, number]): number | null {
  const n = Number(value);
  return value.trim() !== '' && Number.isFinite(n) && n >= min && n <= max ? n : null;
}

export function nextZoom(zoom: number, direction: 1 | -1): number {
  const candidates = direction > 0 ? STEPS.filter((s) => s > zoom + 1e-6) : STEPS.filter((s) => s < zoom - 1e-6);
  return (direction > 0 ? candidates[0] : candidates[candidates.length - 1]) ?? zoom;
}

export const toHex = (c: Rgb) => '#' + c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
export const fromHex = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as unknown as Rgb;

export function Toolbar() {
  const meta = useDocumentStore((s) => s.meta);
  const status = useDocumentStore((s) => s.status);
  const zoom = useDocumentStore((s) => s.zoom);
  const currentPage = useDocumentStore((s) => s.currentPage);
  const formsDirty = useDocumentStore((s) => s.formsDirty);
  const { openWithPicker, setZoom } = useDocumentStore.getState();

  const activeTool = useAnnotationStore((s) => s.activeTool);
  const colors = useAnnotationStore((s) => s.colors);
  const textStyle = useAnnotationStore((s) => s.textStyle);
  const fitToBoxes = useAnnotationStore((s) => s.fitToBoxes);
  const selectedText = useAnnotationStore((s) => {
    const a = s.annotations.find((x) => x.id === s.selectedId);
    return a?.tool === 'textBox' ? (a as TextBoxAnnotation) : null;
  });
  const canUndo = useAnnotationStore((s) => s.undoStack.length > 0);
  const canRedo = useAnnotationStore((s) => s.redoStack.length > 0);
  const annotationsDirty = useAnnotationStore((s) => s.dirty);
  const annotations = useAnnotationStore.getState();

  const fitWidth = () => {
    const scroller = document.querySelector('.viewer-scroller');
    if (meta && scroller) setZoom(fitWidthZoom(meta.pages, scroller.clientWidth));
  };
  const hasDoc = status === 'ready' && meta !== null;
  const unsaved = formsDirty || annotationsDirty;
  const toolHasColor = activeTool !== SELECT_TOOL && activeTool !== 'imageStamp';
  const showTextStyle = activeTool === 'textBox' || selectedText !== null;
  const text = selectedText ?? textStyle;
  const { setTextStyle } = annotations;

  return (
    <header className="toolbar">
      <div className="toolbar-row">
        <button onClick={() => useAppMode.getState().setView('hub')} title="All tools: compress, merge, watermark and more">
          Tools
        </button>
        <button onClick={() => void openWithPicker()} title="Open PDF (Ctrl+O)">
          Open…
        </button>
        <button className="primary" onClick={() => void saveAs()} disabled={!hasDoc} title="Save a copy with your changes (Ctrl+S)">
          Save as…{unsaved && ' •'}
        </button>
        <button onClick={() => useOrganizer.getState().openOrganizer()} title="Combine several PDFs and arrange their pages">
          Merge / Organize
        </button>
        <div className="toolbar-title" title={meta?.fileName}>
          {meta ? (meta.title ?? meta.fileName) : 'No document'}
          {status === 'loading' && <span className="muted"> — loading…</span>}
        </div>
        {hasDoc && (
          <>
            <span className="muted">
              Page {currentPage} / {meta.pageCount}
            </span>
            <div className="group">
              <button onClick={() => setZoom(nextZoom(zoom, -1))} disabled={zoom <= MIN_ZOOM} title="Zoom out (Ctrl+-)">
                −
              </button>
              <button className="zoom-value" onClick={() => setZoom(1)} title="Actual size (Ctrl+0)">
                {Math.round(zoom * 100)}%
              </button>
              <button onClick={() => setZoom(nextZoom(zoom, 1))} disabled={zoom >= MAX_ZOOM} title="Zoom in (Ctrl+=)">
                +
              </button>
              <button onClick={fitWidth} title="Fit width">
                Fit width
              </button>
            </div>
          </>
        )}
      </div>

      {hasDoc && (
        <div className="toolbar-row tools">
          <div className="group" role="radiogroup" aria-label="Tools">
            <button
              className={activeTool === SELECT_TOOL ? 'active' : ''}
              onClick={() => annotations.setTool(SELECT_TOOL)}
              title="Select (V): select text, fill form fields, move or double-click to edit added items"
            >
              Select
            </button>
            {TOOL_ROW.map(({ meta: tool }) => (
              <button
                key={tool.id}
                className={activeTool === tool.id ? 'active' : ''}
                onClick={() => annotations.setTool(tool.id)}
                title={`${tool.description ?? tool.label}${tool.shortcut ? ` (${tool.shortcut.toUpperCase()})` : ''}`}
              >
                {tool.id === 'textBox' ? 'Add text' : tool.label}
              </button>
            ))}
          </div>
          <button
            onClick={() => useWatermarkDialog.getState().openNew()}
            title="Add a diagonal watermark or a bordered stamp to some or all pages"
          >
            Watermark / Stamp
          </button>

          {toolHasColor && (
            <label className="field" title="Colour">
              <input
                type="color"
                value={toHex(colorFor(colors, activeTool))}
                onChange={(e) => annotations.setColor(activeTool, fromHex(e.target.value))}
              />
            </label>
          )}
          {activeTool === 'textBox' && (
            <label
              className="field"
              title="Clicking inside a box printed on the page fits the text to it. A row of letter boxes gets one letter per box."
            >
              <input type="checkbox" checked={fitToBoxes} onChange={(e) => annotations.setFitToBoxes(e.target.checked)} />
              Fit to boxes
            </label>
          )}
          {showTextStyle && (
            <>
              <label className="field" title="Mono gives every letter the same width, so it lines up with printed boxes">
                Font
                <select value={text.font} onChange={(e) => setTextStyle({ font: e.target.value as StandardFont })}>
                  <option value="helvetica">Sans</option>
                  <option value="courier">Mono (for boxes)</option>
                </select>
              </label>
              <div className="group" aria-label="Font style">
                <button
                  className={`style-toggle bold${text.bold ? ' active' : ''}`}
                  aria-pressed={text.bold}
                  onClick={() => setTextStyle({ bold: !text.bold })}
                  title="Bold (Ctrl+B)"
                >
                  B
                </button>
                <button
                  className={`style-toggle italic${text.italic ? ' active' : ''}`}
                  aria-pressed={text.italic}
                  onClick={() => setTextStyle({ italic: !text.italic })}
                  title="Italic (Ctrl+I)"
                >
                  I
                </button>
              </div>
              <label className="field" title="Font size in points">
                Size
                <input
                  type="number"
                  list="font-sizes"
                  min={FONT_SIZE_RANGE[0]}
                  max={FONT_SIZE_RANGE[1]}
                  step={0.5}
                  value={text.fontSize}
                  onChange={(e) => {
                    const size = parseField(e.target.value, FONT_SIZE_RANGE);
                    if (size !== null) setTextStyle({ fontSize: size });
                  }}
                />
                <datalist id="font-sizes">
                  {FONT_SIZES.map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              </label>
              <label className="field" title="Space between letters in points. Use the arrow keys to line letters up with boxes.">
                Spacing
                <input
                  type="number"
                  min={SPACING_RANGE[0]}
                  max={SPACING_RANGE[1]}
                  step={0.1}
                  value={Math.round(text.letterSpacing * 10) / 10}
                  onChange={(e) => {
                    const spacing = parseField(e.target.value, SPACING_RANGE);
                    if (spacing !== null) setTextStyle({ letterSpacing: spacing });
                  }}
                />
              </label>
            </>
          )}

          <div className="group">
            <button onClick={annotations.undo} disabled={!canUndo} title="Undo (Ctrl+Z)">
              Undo
            </button>
            <button onClick={annotations.redo} disabled={!canRedo} title="Redo (Ctrl+Y)">
              Redo
            </button>
          </div>
          <span className="muted hint">
            {activeTool === 'textBox'
              ? 'Click where you want to type. Enter to finish, Shift+Enter for a new line. Click inside a printed box to fit the text to it. Drag the box or its side handles to move or resize.'
              : activeTool === SELECT_TOOL
                ? 'Click a form field to fill it. Drag added items to move them, drag the side handles of a text box to resize, double-click text or a watermark to edit, Delete to remove.'
                : ''}
          </span>
        </div>
      )}
    </header>
  );
}
