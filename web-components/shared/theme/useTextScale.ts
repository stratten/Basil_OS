import { useSyncExternalStore } from 'react';

import { readTextScale, subscribeTextScale } from './textScaleExtent';

/** The page's current text size multiplier. The component re-renders when the host publishes a new text size, so effects that report a window size can list it as a dependency and report again. */
export function useTextScale(): number {
  return useSyncExternalStore(subscribeTextScale, readTextScale, () => 1);
}
