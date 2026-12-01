import { describe, expect, it } from 'vitest'
import type { ActionLine, TaskActivityEntry } from '../types'
import { buildFeedRows } from './feedRows'
import { liveFixture } from './testFixtures'

const action = (id: string, at: number, extra: Partial<ActionLine> = {}): ActionLine => ({ id, label: id, status: 'done', at, task_id: null, task_status: null, ...extra })

describe('buildFeedRows', () => {
  it('puts what was said and what Basil did in the order they happened', () => {
    const rows = buildFeedRows(
      liveFixture({
        transcript: [{ id: 'line-1', role: 'user', text: 'Summarize', at: 1 }, { id: 'line-2', role: 'assistant', text: 'Started', at: 4 }],
        actions: [action('c1', 2), action('c2', 3, { status: 'failed' })],
      }),
      {},
    )
    expect(rows.map((row) => `${row.kind}:${row.key}`)).toEqual(['user:line-1', 'action:c1', 'action:c2', 'assistant:line-2'])
  })

  it('draws overheard speech as its own row, in order, with its reason and a fallback when the reason is missing', () => {
    const rows = buildFeedRows(
      liveFixture({
        transcript: [
          { id: 'line-1', role: 'overheard', text: 'What have they done?', note: 'Heard, but too short to act on', at: 1 },
          { id: 'line-2', role: 'user', text: 'What did I do?', at: 2 },
          { id: 'line-3', role: 'overheard', text: 'Is it raining?', at: 3 },
        ],
      }),
      {},
    )
    expect(rows).toEqual([
      { kind: 'overheard', key: 'line-1', text: 'What have they done?', note: 'Heard, but too short to act on', at: 1 },
      { kind: 'user', key: 'line-2', text: 'What did I do?', at: 2 },
      { kind: 'overheard', key: 'line-3', text: 'Is it raining?', note: 'Heard, but not acted on', at: 3 },
    ])
  })

  it('draws an action with a task as a task row whose phase comes from the task status', () => {
    const [row] = buildFeedRows(liveFixture({ actions: [action('c1', 1, { task_id: 't1', task_status: 'failed' })] }), {})
    expect(row).toMatchObject({ kind: 'task', taskId: 't1' })
    expect(row.kind === 'task' && row.phase.label).toBe("Couldn't complete")
  })

  it('treats a task whose status is not yet known as working', () => {
    const [row] = buildFeedRows(liveFixture({ actions: [action('c1', 1, { task_id: 't1' })] }), {})
    expect(row.kind === 'task' && row.phase.kind).toBe('working')
  })

  it('shows only the last readable steps of that task', () => {
    const entries: TaskActivityEntry[] = [
      { id: '1', type: 'step', content: 'one', detail_kind: 'step_note' },
      { id: '2', type: 'thinking', content: 'private reasoning' },
      { id: '3', type: 'step', content: 'two', detail_kind: 'step_note' },
      { id: '4', type: 'step', content: 'three', detail_kind: 'step_note' },
      { id: '5', type: 'step', content: 'four', detail_kind: 'step_note' },
    ]
    const [row] = buildFeedRows(liveFixture({ actions: [action('c1', 1, { task_id: 't1', task_status: 'processing' })] }), { t1: entries, other: [{ id: 'x', type: 'step', content: 'elsewhere', detail_kind: 'step_note' }] })
    expect(row.kind === 'task' && row.steps.map((step) => step.content)).toEqual(['two', 'three', 'four'])
  })

  it('tells an error and a notice from an ordinary action by the backend naming', () => {
    const rows = buildFeedRows(liveFixture({ actions: [action('error-4', 1, { status: 'failed' }), action('background-5', 2), action('background-6', 3, { status: 'failed' })] }), {})
    expect(rows.map((row) => row.kind)).toEqual(['error', 'notice', 'notice'])
    expect(rows.map((row) => (row.kind === 'notice' ? row.ok : null))).toEqual([null, true, false])
  })

  it('draws an empty session as no rows', () => {
    expect(buildFeedRows(liveFixture(), {})).toEqual([])
  })
})
