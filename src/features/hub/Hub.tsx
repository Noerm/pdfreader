import { Fragment, useRef, useState } from 'react';

import { useAppMode } from '../../stores/appModeStore';
import { useDocumentStore } from '../../stores/documentStore';
import { useCompress } from '../compress/compressStore';
import { useOrganizer } from '../organizer/organizerStore';
import { useWatermarkDialog } from '../watermark/watermarkDialogStore';
import { HUB_TOOLS, nextTabIndex, TAB_LABELS, tabsFor, toolsIn, type Badge, type HubTab, type ToolId } from './tools';
import './hub.css';

const TABS = tabsFor(HUB_TOOLS);

const hasDocument = () => {
  const { status, meta } = useDocumentStore.getState();
  return status === 'ready' && meta !== null;
};

/** Uses the open document, or asks for one first. False if the user cancelled the picker. */
async function ensureDocument(): Promise<boolean> {
  if (hasDocument()) {
    useAppMode.getState().setView('viewer');
    return true;
  }
  await useDocumentStore.getState().openWithPicker();
  return hasDocument();
}

const ACTIONS: Record<ToolId, () => void | Promise<void>> = {
  compress: () => useCompress.getState().open(),
  merge: () => useOrganizer.getState().openOrganizer(),
  edit: async () => {
    await ensureDocument();
  },
  watermark: async () => {
    if (await ensureDocument()) useWatermarkDialog.getState().openNew();
  },
};

function Badges({ badges }: { badges: Badge[] }) {
  return (
    <div className="hub-badges" aria-hidden="true">
      {badges.map((b, i) => (
        <Fragment key={i}>
          {b.to && <span className="hub-arrow">→</span>}
          <span className={`hub-badge hub-badge-${b.kind}`}>{b.kind.toUpperCase()}</span>
        </Fragment>
      ))}
    </div>
  );
}

/** Start screen: every tool as a card, filtered by category tabs. */
export function Hub() {
  const [tab, setTab] = useState<HubTab>('all');
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const meta = useDocumentStore((s) => (s.status === 'ready' ? s.meta : null));
  const loading = useDocumentStore((s) => s.status === 'loading');
  const error = useDocumentStore((s) => s.error);

  const onTabKey = (e: React.KeyboardEvent, index: number) => {
    const next = nextTabIndex(e.key, index, TABS.length);
    const nextTab = next === null ? undefined : TABS[next];
    if (next === null || !nextTab) return;
    e.preventDefault();
    setTab(nextTab);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="hub">
      <header className="toolbar">
        <div className="toolbar-row">
          <button onClick={() => void useDocumentStore.getState().openWithPicker()} title="Open PDF (Ctrl+O)">
            Open…
          </button>
          <div className="toolbar-title">PDF Reader</div>
          {meta && (
            <button
              className="primary"
              onClick={() => useAppMode.getState().setView('viewer')}
              title="Back to the document you were working on"
            >
              Back to {meta.title ?? meta.fileName}
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="banner banner-error" role="alert">
          {error}
          <button onClick={() => useDocumentStore.getState().setError(null)}>Dismiss</button>
        </div>
      )}

      <main className="hub-body">
        <div className="hub-inner">
          <div className="hub-tabs" role="tablist" aria-label="Tool categories">
            {TABS.map((t, i) => (
              <button
                key={t}
                ref={(el) => (tabRefs.current[i] = el)}
                role="tab"
                id={`hub-tab-${t}`}
                aria-selected={tab === t}
                aria-controls="hub-panel"
                tabIndex={tab === t ? 0 : -1}
                className={`hub-tab${tab === t ? ' selected' : ''}`}
                onClick={() => setTab(t)}
                onKeyDown={(e) => onTabKey(e, i)}
              >
                {TAB_LABELS[t]}
              </button>
            ))}
          </div>

          <div className="hub-grid" role="tabpanel" id="hub-panel" aria-labelledby={`hub-tab-${tab}`}>
            {toolsIn(HUB_TOOLS, tab).map((tool) => (
              <button
                key={tool.id}
                className="hub-card"
                disabled={loading}
                onClick={() => void ACTIONS[tool.id]()}
              >
                <Badges badges={tool.badges} />
                <span className="hub-card-title">{tool.title}</span>
                <span className="hub-card-description">{tool.description}</span>
              </button>
            ))}
          </div>

          <p className="muted hub-hint">
            {loading ? 'Opening…' : 'Drop a PDF anywhere on this window to open it.'}
          </p>
        </div>
      </main>
    </div>
  );
}
