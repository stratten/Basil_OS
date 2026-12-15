import { useSyncExternalStore } from 'react';

export interface StandingRulesPopoverState {
  openForRootId: string | null;
  focusRuleId: string | null;
  source: 'composer' | 'overview' | 'callout' | null;
  ownerId: string | null;
}

const CLOSED: StandingRulesPopoverState = Object.freeze({
  openForRootId: null,
  focusRuleId: null,
  source: null,
  ownerId: null,
});

let state: StandingRulesPopoverState = CLOSED;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function openStandingRulesPopover(
  rootTaskId: string,
  options?: { focusRuleId?: string | null; source?: 'composer' | 'overview' | 'callout'; ownerId?: string | null },
): void {
  state = {
    openForRootId: rootTaskId,
    focusRuleId: options?.focusRuleId ?? null,
    source: options?.source ?? 'composer',
    ownerId: options?.ownerId ?? null,
  };
  emit();
}

export function closeStandingRulesPopover(): void {
  if (state.openForRootId === null) return;
  state = CLOSED;
  emit();
}

export function toggleStandingRulesPopover(
  rootTaskId: string,
  source: 'composer' | 'overview' | 'callout' = 'composer',
  ownerId: string | null = null,
): void {
  if (
    state.openForRootId === rootTaskId
    && state.source === source
    && (ownerId === null || state.ownerId === ownerId)
  ) {
    closeStandingRulesPopover();
    return;
  }
  openStandingRulesPopover(rootTaskId, { source, ownerId });
}

export function useStandingRulesPopoverState(): StandingRulesPopoverState {
  return useSyncExternalStore(subscribe, () => state, () => CLOSED);
}
