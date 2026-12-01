import { useSyncExternalStore } from 'react'

let currentLevel = 0
const listeners = new Set<() => void>()

/** The microphone level the Mac app pushes about fifteen times a second. It lives outside React state so a level tick re-renders only the orb that reads it. */
export function publishVoiceMeter(level: number): void {
  const clamped = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0
  if (currentLevel === clamped) return
  currentLevel = clamped
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function getSnapshot(): number {
  return currentLevel
}

export function useVoiceMeter(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
