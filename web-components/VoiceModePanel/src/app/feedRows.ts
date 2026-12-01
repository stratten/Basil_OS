import { selectActivityTrail } from '@shared/status/activityText'
import { deriveRunPhase, type RunPhase } from '@shared/status/runPhase'
import type { ActionLine, ActionStatus, LiveSession, TaskActivityEntry, TranscriptLine } from '../types'
import { OVERHEARD_FALLBACK_NOTE } from './voiceModeText'

/** The backend names an action by what it is: a request that could not be carried out starts `error-`, and a task that finished on its own starts `background-`. */
const ERROR_ACTION_PREFIX = 'error-'
const BACKGROUND_ACTION_PREFIX = 'background-'

export type FeedRow =
  | { kind: 'user' | 'assistant'; key: string; text: string; at: number }
  | { kind: 'overheard'; key: string; text: string; note: string; at: number }
  | { kind: 'action'; key: string; label: string; status: ActionStatus }
  | { kind: 'task'; key: string; label: string; taskId: string; phase: RunPhase; steps: TaskActivityEntry[] }
  | { kind: 'notice'; key: string; label: string; ok: boolean }
  | { kind: 'error'; key: string; text: string }

function rowOfAction(action: ActionLine, trails: Record<string, TaskActivityEntry[]>): FeedRow {
  if (action.id.startsWith(ERROR_ACTION_PREFIX)) return { kind: 'error', key: action.id, text: action.label }
  if (action.id.startsWith(BACKGROUND_ACTION_PREFIX)) return { kind: 'notice', key: action.id, label: action.label, ok: action.status === 'done' }
  if (action.task_id) {
    return {
      kind: 'task',
      key: action.id,
      label: action.label,
      taskId: action.task_id,
      phase: deriveRunPhase({ status: action.task_status ?? 'processing', outcome: action.task_outcome ?? undefined }),
      steps: selectActivityTrail(trails[action.task_id] ?? []),
    }
  }
  return { kind: 'action', key: action.id, label: action.label, status: action.status }
}

function rowOfLine(line: TranscriptLine): FeedRow {
  if (line.role === 'overheard') return { kind: 'overheard', key: line.id, text: line.text, note: line.note ?? OVERHEARD_FALLBACK_NOTE, at: line.at }
  return { kind: line.role, key: line.id, text: line.text, at: line.at }
}

/** The conversation in the order it happened: what the person said, what Basil did about it, and what Basil said back. */
export function buildFeedRows(live: LiveSession, trails: Record<string, TaskActivityEntry[]>): FeedRow[] {
  const entries: Array<{ at: number; row: FeedRow }> = [
    ...live.transcript.map((line) => ({ at: line.at, row: rowOfLine(line) })),
    ...live.actions.map((action) => ({ at: action.at, row: rowOfAction(action, trails) })),
  ]
  // The sort is stable, so a line and an action stamped at the same instant keep the order the backend made them in.
  return entries.sort((first, second) => first.at - second.at).map((entry) => entry.row)
}
