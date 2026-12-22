import { DEFAULT_VIEWS, type PensieveLayoutMode } from './pensieveViews';

/** What Pensieve opens with on this device. Nothing here syncs between devices. A null field follows the built-in default. */
export interface StartupPrefs {
  /** A built-in view id or `saved:` followed by a saved view's id. */
  viewId: string | null;
  layout: PensieveLayoutMode | null;
  /** True or false forces the Hide finished toggle on or off at launch. Null follows the view. */
  hideFinished: boolean | null;
}

export const EMPTY_STARTUP_PREFS: StartupPrefs = { viewId: null, layout: null, hideFinished: null };

const STORAGE_KEY = 'basil.pensieve.startupPrefs';
const SAVED_VIEW_PREFIX = 'saved:';
const LAYOUTS: readonly string[] = ['grouped_cards', 'table', 'constellation'];
const BUILT_IN_VIEW_IDS: readonly string[] = DEFAULT_VIEWS.map((view) => view.id);

export function isStartupEmpty(prefs: StartupPrefs): boolean {
  return prefs.viewId === null && prefs.layout === null && prefs.hideFinished === null;
}

/** Turns anything read from storage into valid preferences, dropping what it does not recognize. */
export function sanitizeStartupPrefs(raw: unknown): StartupPrefs {
  if (typeof raw !== 'object' || raw === null) return EMPTY_STARTUP_PREFS;
  const input = raw as Record<string, unknown>;
  const viewId = typeof input.viewId === 'string'
    && (BUILT_IN_VIEW_IDS.includes(input.viewId) || (input.viewId.startsWith(SAVED_VIEW_PREFIX) && input.viewId.length > SAVED_VIEW_PREFIX.length))
    ? input.viewId
    : null;
  const layout = typeof input.layout === 'string' && LAYOUTS.includes(input.layout) ? (input.layout as PensieveLayoutMode) : null;
  const hideFinished = typeof input.hideFinished === 'boolean' ? input.hideFinished : null;
  const prefs: StartupPrefs = { viewId, layout, hideFinished };
  return isStartupEmpty(prefs) ? EMPTY_STARTUP_PREFS : prefs;
}

export function loadStartupPrefs(): StartupPrefs {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (!stored) return EMPTY_STARTUP_PREFS;
    return sanitizeStartupPrefs(JSON.parse(stored));
  } catch {
    return EMPTY_STARTUP_PREFS;
  }
}

export function saveStartupPrefs(prefs: StartupPrefs): void {
  try {
    if (isStartupEmpty(prefs)) {
      window.localStorage.removeItem(STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Storage can be unavailable or full. The preferences still apply for this session.
  }
}

/** The view to open first. A saved view is applied later, once the saved views have loaded, so it falls back to the first built-in view here. */
export function initialViewId(prefs: StartupPrefs): string {
  return prefs.viewId !== null && BUILT_IN_VIEW_IDS.includes(prefs.viewId) ? prefs.viewId : DEFAULT_VIEWS[0].id;
}

export function savedViewIdFromStartup(prefs: StartupPrefs): string | null {
  return prefs.viewId !== null && prefs.viewId.startsWith(SAVED_VIEW_PREFIX) ? prefs.viewId.slice(SAVED_VIEW_PREFIX.length) : null;
}
