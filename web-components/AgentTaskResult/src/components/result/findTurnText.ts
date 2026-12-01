import { plainMarkdownText } from '@shared/text/plainMarkdownText';
import { normalizeFindQuery } from '@shared/find/findText';
import type { AgentTaskHistoryItem } from '../../types';

const NO_TURNS: ReadonlySet<string> = new Set();
const turnTextCache = new WeakMap<AgentTaskHistoryItem, string>();

function turnSearchText(item: AgentTaskHistoryItem): string {
  const cached = turnTextCache.get(item);
  if (cached !== undefined) return cached;
  const text = `${plainMarkdownText(item.agentTaskText)}\n${plainMarkdownText(item.result)}`.toLowerCase();
  turnTextCache.set(item, text);
  return text;
}

/** The earlier turns that contain the query. A folded turn only draws a short preview, so the find bar opens these for as long as it holds the query, which puts their full text in front of the search. */
export function revealedTurnIdsForFind(history: readonly AgentTaskHistoryItem[], query: string): ReadonlySet<string> {
  const needle = normalizeFindQuery(query);
  if (!needle) return NO_TURNS;
  const ids = history.filter(item => turnSearchText(item).includes(needle)).map(item => item.id);
  return ids.length === 0 ? NO_TURNS : new Set(ids);
}
