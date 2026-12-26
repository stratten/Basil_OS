const STORAGE_KEY = 'basil.pensieve.constellation.bloom';

/** Whether the 3D map draws its bloom. On unless the user has turned it off, and the choice is kept across sessions. */
export function loadBloomEnabled(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function saveBloomEnabled(enabled: boolean): void {
  try {
    if (enabled) {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, 'off');
    }
  } catch {
    // Storage can be unavailable or full. The choice still applies for this session.
  }
}
