import { create } from 'zustand';

import { onDocumentChanged } from './documentStore';

/**
 * Which full-window screen is showing. Merge / Organize is separate: while it is open it
 * covers whichever of these is current, and closing it returns there.
 */
export type AppView = 'hub' | 'viewer' | 'compress';

interface AppModeState {
  view: AppView;
  setView(view: AppView): void;
}

export const useAppMode = create<AppModeState>()((set) => ({
  view: 'hub',
  setView(view) {
    set({ view });
  },
}));

// Opening a document always shows it; closing the last one returns to the hub.
onDocumentChanged((meta) => useAppMode.getState().setView(meta ? 'viewer' : 'hub'));
