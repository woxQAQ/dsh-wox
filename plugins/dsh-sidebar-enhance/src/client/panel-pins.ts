/** In-memory pin choices for bridged `sidebar.panellist` launchers. */

import { createObservableStore, type ObservableSnapshot } from "./store.ts";

/** Panel whose launcher always shows and never enters the unpin customization list. */
export const FIXED_PANEL_ID = "plugins";

const NO_PANELS: readonly string[] = [];

export interface PanelPins {
  readonly unpinned: ObservableSnapshot<readonly string[]>;
  readonly setPinned: (id: string, pinned: boolean) => void;
}

export function createPanelPins(): PanelPins {
  const store = createObservableStore<readonly string[]>(NO_PANELS);
  return {
    unpinned: {
      getSnapshot: () => store.getSnapshot(),
      subscribe: (listener) => store.subscribe(listener),
    },
    setPinned: (id, pinned) => {
      const current = store.getSnapshot();
      if (id === FIXED_PANEL_ID || pinned !== current.includes(id)) return;
      store.set(pinned ? current.filter((entry) => entry !== id) : [...current, id]);
    },
  };
}
