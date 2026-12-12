import { useSyncExternalStore } from 'react'
import {
  DEFAULT_DATE_DISPLAY_PREFERENCES,
  normalizeDateDisplayPreferences,
  type DateDisplayPreferences,
} from './timestampDisplay'

/**
 * The one place a web view learns how the user wants dates and times written.
 *
 * The host sets `window.__basilDateDisplay` in a document-start script, so the first paint is already right, and calls `window.__basilApplyDateDisplay` on every web view in the app when the preference changes. Surfaces read the value with `useDateDisplayPreferences` and pass it to the formatters in `timestampDisplay.ts`; none of them needs its own bridge message for it.
 */

declare global {
  interface Window {
    __basilDateDisplay?: unknown
    __basilApplyDateDisplay?: (raw: unknown) => void
  }
}

function initialPreferences(): DateDisplayPreferences {
  if (typeof window === 'undefined') return { ...DEFAULT_DATE_DISPLAY_PREFERENCES }
  return normalizeDateDisplayPreferences(window.__basilDateDisplay as Parameters<typeof normalizeDateDisplayPreferences>[0])
}

let current: DateDisplayPreferences = initialPreferences()
const listeners = new Set<() => void>()

function samePreferences(a: DateDisplayPreferences, b: DateDisplayPreferences): boolean {
  return a.style === b.style && a.dateFormat === b.dateFormat && a.timeFormat === b.timeFormat
}

/** Applies a host payload (`{ style, dateFormat, timeFormat }`); missing or unrecognized fields fall back to their defaults. Subscribers run only when something actually changed. */
export function applyHostDateDisplayPreferences(raw: unknown): void {
  const next = normalizeDateDisplayPreferences(raw as Parameters<typeof normalizeDateDisplayPreferences>[0])
  if (samePreferences(next, current)) return
  current = next
  listeners.forEach((listener) => listener())
}

export function getDateDisplayPreferences(): DateDisplayPreferences {
  return current
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The current preferences, re-rendering the caller when the host pushes a change. */
export function useDateDisplayPreferences(): DateDisplayPreferences {
  return useSyncExternalStore(subscribe, getDateDisplayPreferences, getDateDisplayPreferences)
}

if (typeof window !== 'undefined') {
  window.__basilApplyDateDisplay = applyHostDateDisplayPreferences
}
