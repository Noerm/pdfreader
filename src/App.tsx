import { useEffect } from 'react';

import { copyItem, duplicateItem, hasCopiedItem, pasteItem } from './features/annotations/itemActions';
import { CompressTool } from './features/compress/CompressTool';
import { useCompress } from './features/compress/compressStore';
import { saveAs } from './features/export/saveAs';
import { Hub } from './features/hub/Hub';
import { Organizer } from './features/organizer/Organizer';
import { useOrganizer } from './features/organizer/organizerStore';
import { PdfViewer } from './features/viewer/PdfViewer';
import { nextZoom, Toolbar } from './features/viewer/Toolbar';
import { WatermarkDialog } from './features/watermark/WatermarkDialog';
import { useWatermarkDialog } from './features/watermark/watermarkDialogStore';
import { onDocumentOpened } from './ipc/commands';
import { defaultRegistry } from './plugins';
import { SELECT_TOOL, useAnnotationStore, type TextStyle } from './stores/annotationStore';
import { useAppMode } from './stores/appModeStore';
import { useDocumentStore } from './stores/documentStore';
import './features/viewer/viewer.css';
import './styles.css';

/** Typing into a form field or the text editor must never trigger app shortcuts. */
function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}

export function App() {
  const status = useDocumentStore((s) => s.status);
  const meta = useDocumentStore((s) => s.meta);
  const pdf = useDocumentStore((s) => s.pdf);
  const error = useDocumentStore((s) => s.error);
  const notice = useDocumentStore((s) => s.notice);

  const organizerOpen = useOrganizer((s) => s.open);
  const view = useAppMode((s) => s.view);

  // PDFs dropped on the window are opened by Rust, which then notifies us.
  // While Merge / Organize or Compress is open they go there instead of the viewer.
  useEffect(() => {
    const unlisten = onDocumentOpened((opened) => {
      if (useOrganizer.getState().open) useOrganizer.getState().addFiles([opened]);
      else if (useAppMode.getState().view === 'compress') useCompress.getState().useDroppedFile(opened);
      else void useDocumentStore.getState().load(opened);
    });
    return () => void unlisten.then((stop) => stop()).catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The watermark dialog handles its own keys (Esc); Delete/undo must not touch the page behind it.
      if (useWatermarkDialog.getState().open) return;
      // Merge / Organize has its own keys and the viewer is not shown.
      if (useOrganizer.getState().open) return;
      // Other screens: only Ctrl+O (from the hub); viewer shortcuts must not act on a hidden document.
      const view = useAppMode.getState().view;
      if (view !== 'viewer') {
        if (view === 'hub' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
          e.preventDefault();
          void useDocumentStore.getState().openWithPicker();
        }
        return;
      }
      const docs = useDocumentStore.getState();
      const annotations = useAnnotationStore.getState();
      const key = e.key.toLowerCase();

      if (e.ctrlKey || e.metaKey) {
        const actions: Record<string, () => void> = {
          o: () => void docs.openWithPicker(),
          s: () => void saveAs(),
          '=': () => docs.setZoom(nextZoom(docs.zoom, 1)),
          '+': () => docs.setZoom(nextZoom(docs.zoom, 1)),
          '-': () => docs.setZoom(nextZoom(docs.zoom, -1)),
          '0': () => docs.setZoom(1),
        };
        // Inside a field, Ctrl+Z/Y belong to the field's own undo.
        if (!isTyping(e.target)) {
          actions.z = e.shiftKey ? annotations.redo : annotations.undo;
          actions.y = annotations.redo;
          // Copy / paste / duplicate added items. Ctrl+C on selected page text keeps copying the text.
          const selectedId = annotations.selectedId;
          const textSelected = (window.getSelection()?.toString() ?? '') !== '';
          if (selectedId && !textSelected) actions.c = () => copyItem(selectedId);
          if (selectedId) actions.d = () => duplicateItem(selectedId);
          if (hasCopiedItem()) actions.v = () => void pasteItem(docs.currentPage);
          // Bold/italic for the selected text box, or for new text while the text tool is on.
          const selected = annotations.annotations.find((a) => a.id === annotations.selectedId);
          const text = selected?.tool === 'textBox' ? (selected as unknown as TextStyle) : null;
          if (text || annotations.activeTool === 'textBox') {
            const current = text ?? annotations.textStyle;
            actions.b = () => annotations.setTextStyle({ bold: !current.bold });
            actions.i = () => annotations.setTextStyle({ italic: !current.italic });
          }
        }
        const action = actions[key];
        if (action) {
          e.preventDefault();
          action();
        }
        return;
      }

      if (isTyping(e.target) || e.altKey) return;
      const selected = annotations.annotations.find((a) => a.id === annotations.selectedId);
      if ((e.key === 'Delete' || e.key === 'Backspace') && annotations.selectedId) {
        e.preventDefault();
        annotations.remove(annotations.selectedId);
      } else if ((e.key === 'Enter' || e.key === 'F2') && selected && defaultRegistry.get(selected.tool)?.edit) {
        // Edit the selected text box, cursor at the end.
        e.preventDefault();
        annotations.requestEdit(selected.id);
      } else if (e.key === 'Escape') {
        if (annotations.activeTool !== SELECT_TOOL) annotations.setTool(SELECT_TOOL);
        else annotations.select(null);
      } else if (key === 'v') {
        annotations.setTool(SELECT_TOOL);
      } else if (docs.pdf) {
        const tool = defaultRegistry.byShortcut(key);
        if (tool) annotations.setTool(tool.meta.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (organizerOpen) {
    return (
      <div className="app">
        <Organizer />
      </div>
    );
  }

  if (view === 'compress') {
    return (
      <div className="app">
        <CompressTool />
      </div>
    );
  }

  if (view === 'hub') {
    return (
      <div className="app">
        <Hub />
      </div>
    );
  }

  return (
    <div className="app">
      <Toolbar />
      {error && (
        <div className="banner banner-error" role="alert">
          {error}
          <button onClick={() => useDocumentStore.getState().setError(null)}>Dismiss</button>
        </div>
      )}
      {notice && !error && (
        <div className="banner banner-info" role="status">
          {notice}
          <button onClick={() => useDocumentStore.getState().setNotice(null)}>Dismiss</button>
        </div>
      )}
      {status === 'ready' && pdf && meta ? (
        <PdfViewer key={meta.docId} pdf={pdf} pages={meta.pages} />
      ) : (
        <div className="empty-state">
          {status === 'loading' ? (
            <p>Opening {meta?.fileName}…</p>
          ) : (
            <>
              <p>Open a PDF to start.</p>
              <p className="muted">Use the Open button, press Ctrl+O, or drop a PDF onto this window.</p>
            </>
          )}
        </div>
      )}
      <WatermarkDialog />
    </div>
  );
}
