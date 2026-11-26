import * as api from '../../services/api';
import type { DisplayableAgentTask } from '../../types';
import type { SearchFocus } from '@shared/search/searchFocusStore';
import { forgetTurnTimelines } from '../../store/turnTimelineStore';
import { mapDetailToDisplayable } from './sidebarUtils';

export interface LoadedHistoryResult {
  displayable: DisplayableAgentTask;
  /** Present only when the search box had text and at least one turn of the chain matched it. */
  focus: Omit<SearchFocus, 'nonce'> | null;
}

/** How many finished chains are kept for reopening. Each holds one lean copy of its chain, so a few cost little. */
export const MAX_CACHED_HISTORY_CHAINS = 5;

interface CachedChain {
  displayable: DisplayableAgentTask;
  /** The server's name for the stored state this copy was built from. */
  chainVersion: string;
  turnIds: string[];
}

// Least recently opened first.
const cachedChains = new Map<string, CachedChain>();

export function clearHistoryResultCache(): void {
  cachedChains.clear();
}

function copyOf(displayable: DisplayableAgentTask): DisplayableAgentTask {
  return { ...displayable, agentTaskHistory: [...displayable.agentTaskHistory] };
}

function remember(rootTaskId: string, chain: CachedChain): void {
  cachedChains.delete(rootTaskId);
  cachedChains.set(rootTaskId, chain);
  while (cachedChains.size > MAX_CACHED_HISTORY_CHAINS) {
    const oldest = cachedChains.keys().next().value;
    if (oldest === undefined) break;
    cachedChains.delete(oldest);
  }
}

/**
 * The copy kept from the last time this chain was opened, when the server confirms the chain has not changed since. A chain that did change, or a check that fails, falls through to a fresh load.
 */
async function reusableCopy(rootTaskId: string): Promise<DisplayableAgentTask | null> {
  const cached = cachedChains.get(rootTaskId);
  if (!cached) return null;
  try {
    const current = await api.getAgentTaskChainVersion(rootTaskId);
    if (current.settled && current.chain_version === cached.chainVersion) {
      remember(rootTaskId, cached);
      return copyOf(cached.displayable);
    }
    // The chain moved on, so timelines fetched for its turns may be stale too.
    forgetTurnTimelines(cached.turnIds);
  } catch (error) {
    console.debug('[Sidebar] Chain version check failed; reloading the chain:', error);
  }
  cachedChains.delete(rootTaskId);
  return null;
}

async function loadDisplayable(rootTaskId: string): Promise<DisplayableAgentTask> {
  const reused = await reusableCopy(rootTaskId);
  if (reused) return reused;
  const detail = await api.getAgentTaskDetail(rootTaskId);
  const displayable = mapDetailToDisplayable(detail);
  // The server names a version only for a chain that has finished and gone quiet, which is the only kind worth keeping.
  if (detail.chain_version) {
    remember(rootTaskId, {
      displayable,
      chainVersion: detail.chain_version,
      turnIds: [detail.id, ...(detail.follow_ups ?? []).map(followUp => followUp.id)],
    });
    return copyOf(displayable);
  }
  return displayable;
}

/**
 * Load a finished chain for the result window. When the sidebar search box has text, the turns that matched it are
 * fetched alongside the detail so the window can open the right turn. The matches call is best-effort: if it fails the
 * chain still opens normally, because the search jump is a convenience and never a reason to refuse to show the task.
 *
 * A finished chain that was opened before is served from memory after one small version check, so going back to a long chain does not pay for loading it again.
 */
export async function loadHistoryResult(rootTaskId: string, searchText: string): Promise<LoadedHistoryResult> {
  const query = searchText.trim();
  const [displayable, matches] = await Promise.all([
    loadDisplayable(rootTaskId),
    query
      ? api.getAgentTaskSearchMatches(rootTaskId, query).catch((err: unknown) => {
        console.warn('[Sidebar] Search-match lookup failed; opening the task without a jump:', err);
        return null;
      })
      : Promise.resolve(null),
  ]);
  const matchedTurnIds = matches?.matched_turn_ids ?? [];
  if (!matches || matchedTurnIds.length === 0) return { displayable, focus: null };
  return {
    displayable,
    focus: {
      scopeId: displayable.rootTaskId || displayable.agentTaskId,
      query,
      tokens: matches.tokens,
      matchedIds: matchedTurnIds,
    },
  };
}
