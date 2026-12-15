import type { WSEvent } from '../../types';
import { agentStore } from '../../store/agentStore';
import { isBackgroundStartEvent } from '../../store/agentStore/backgroundOrigin';
import { seedDurableFollowUpHistory } from './agentHydration';

/**
 * A run Basil starts on its own (a scheduled check, or Basil continuing its task) on a chain this window does not hold opens a bare entry for the chain: no title and none of the earlier turns. The run is deliberately not selected, so nothing opens the chain and fills the entry in, and the bare entry stands in the sidebar for the chain's real row under the new run's own prompt, until the chain is reopened.
 *
 * Call this with each live event before it is applied. It returns the chain root the event is about to open that way, and undefined for every other event, including one for a chain the window already holds.
 */
export function chainAboutToOpenForBackgroundRun(event: WSEvent): string | undefined {
  if (!isBackgroundStartEvent(event.event_type as string, event)) return undefined;
  const rootId = event.root_task_id;
  const runId = event.agent_task_id;
  if (typeof rootId !== 'string' || !rootId || typeof runId !== 'string' || !runId || rootId === runId) return undefined;
  return agentStore.findOpenEntryForTask(rootId) === undefined ? rootId : undefined;
}

/** Loads the chain's title and earlier turns onto the entry the run just opened. The run's own turn is left out, and its backend row may not exist yet because the origin event is sent first, which seeding does not need. */
export function seedChainOpenedByBackgroundRun(rootId: string, runId: string): Promise<void> {
  return seedDurableFollowUpHistory(rootId, runId);
}
