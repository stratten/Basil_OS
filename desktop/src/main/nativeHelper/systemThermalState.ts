/** The machine's thermal state, the way `ProcessInfo.processInfo.thermalState` gives it to the Swift host: one value for the whole process, with a notification when it changes. */
export type ThermalStateName = 'nominal' | 'fair' | 'serious' | 'critical';

let current: ThermalStateName = 'nominal';
const listeners = new Set<() => void>();

/** `MeetingThermalStateName.name(for:)`: anything unrecognized, including Electron's `unknown`, reads as nominal. */
export function thermalStateName(raw: unknown): ThermalStateName {
  return raw === 'fair' || raw === 'serious' || raw === 'critical' ? raw : 'nominal';
}

export function currentThermalState(): ThermalStateName {
  return current;
}

export function setThermalState(raw: unknown): void {
  const next = thermalStateName(raw);
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

/** `ProcessInfo.thermalStateDidChangeNotification`. */
export function onThermalStateChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
