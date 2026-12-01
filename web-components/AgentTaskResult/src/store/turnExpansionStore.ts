import { useSyncExternalStore } from 'react';
import type { ChainExpansionMode } from '../app/display/chainExpansionPreference';

/**
 * What the run rail needs to offer expand all and collapse all for the earlier turns. The turns that are open belong to the result content, which is a sibling of the rail and not its parent, so it publishes them here and the rail reads them. It is empty until a result content is on screen and again when it leaves.
 */
export interface TurnExpansionState {
  mode: ChainExpansionMode;
  priorTurnCount: number;
  expandedCount: number;
  onExpandAll: () => void;
  onCollapseAll: () => void;
}

let current: TurnExpansionState | null = null;
const listeners = new Set<() => void>();

export function publishTurnExpansion(next: TurnExpansionState | null): void {
  current = next;
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useTurnExpansion(): TurnExpansionState | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}

export function resetTurnExpansionForTests(): void {
  publishTurnExpansion(null);
}
