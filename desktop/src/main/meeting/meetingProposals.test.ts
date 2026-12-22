import { describe, expect, it, vi } from 'vitest';
import type { BackendApiClient } from '../backend/backendApiClient';
import { decodeProposal, type MeetingActionProposalRecord } from './meetingAnalysisResult';
import { MeetingProposalStore } from './meetingProposals';

function wire(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    source_action_item_index: null,
    source_action_item_indexes: null,
    source_task: `Task ${id}`,
    source_context: null,
    source_timestamp: null,
    source_speaker: null,
    suggested_agent_task: `Do ${id}`,
    capability_type: 'email',
    confidence: 0.8,
    why_basil_can_help: 'Because.',
    missing_information: [],
    requires_user_confirmation: true,
    execution_mode: null,
    workspace_source: 'meeting_analysis',
    execution_status: 'proposed',
    submitted_agent_task_id: null,
    todo_id: null,
    ...overrides,
  };
}

function record(id: string, overrides: Record<string, unknown> = {}): MeetingActionProposalRecord {
  return decodeProposal(wire(id, overrides), id);
}

function makeStore(proposals: MeetingActionProposalRecord[], postJson: (path: string, body?: unknown) => Promise<unknown>) {
  const onChange = vi.fn();
  const api = { postJson, putJson: vi.fn(), getJson: vi.fn() } as unknown as BackendApiClient;
  return { store: new MeetingProposalStore(proposals, 'meeting-1', 'analysis.json', api, onChange), onChange };
}

describe('decodeProposal combination fields', () => {
  it('defaults the combination fields for an ordinary proposal', () => {
    const decoded = record('a');
    expect(decoded.relatedGroupLabel).toBeNull();
    expect(decoded.combinedFromIds).toEqual([]);
    expect(decoded.combinedIntoId).toBeNull();
  });

  it('reads the label and the combination links', () => {
    const decoded = record('c', { related_group_label: 'Acme', combined_from_ids: ['a', 'b'], combined_into_id: 'z' });
    expect(decoded.relatedGroupLabel).toBe('Acme');
    expect(decoded.combinedFromIds).toEqual(['a', 'b']);
    expect(decoded.combinedIntoId).toBe('z');
  });
});

describe('MeetingProposalStore.combine', () => {
  it('posts each current draft, inserts the combination at the first original, and hides the originals from the active list', async () => {
    const postJson = vi.fn(async () => wire('combined-1', { capability_type: 'combined', combined_from_ids: ['a', 'b'] }));
    const { store, onChange } = makeStore([record('x'), record('a'), record('b')], postJson);
    store.proposals[1].suggestedAgentTask = 'Do a';

    await store.combine(['b', 'a'], '  Acme follow-ups ');

    expect(postJson).toHaveBeenCalledTimes(1);
    const [path, body] = postJson.mock.calls[0] as unknown as [string, { items: Array<{ proposal_id: string; suggested_agent_task: string }>; title: string }];
    expect(path).toBe('/meetings/meeting-1/analyses/analysis.json/proposals/combine');
    expect(body.items).toEqual([
      { proposal_id: 'b', suggested_agent_task: 'Do b' },
      { proposal_id: 'a', suggested_agent_task: 'Do a' },
    ]);
    expect(body.title).toBe('Acme follow-ups');
    expect(store.proposals.map((p) => p.id)).toEqual(['x', 'combined-1', 'a', 'b']);
    expect(store.proposals.filter((p) => p.combinedIntoId === 'combined-1').map((p) => p.id)).toEqual(['a', 'b']);
    expect(store.activeProposals.map((p) => p.id)).toEqual(['x', 'combined-1']);
    expect(onChange).toHaveBeenCalled();
  });

  it('sends a locally edited draft rather than the stored one', async () => {
    const postJson = vi.fn(async () => wire('combined-1', { combined_from_ids: ['a', 'b'] }));
    const { store } = makeStore([record('a'), record('b')], postJson);
    (store as unknown as { drafts: Map<string, string> }).drafts.set('a', 'Edited a');
    await store.combine(['a', 'b'], null);
    const body = (postJson.mock.calls[0] as unknown as [string, { items: Array<{ suggested_agent_task: string }>; title: unknown }])[1];
    expect(body.items[0].suggested_agent_task).toBe('Edited a');
    expect(body.title).toBeNull();
  });

  it('refuses without a request when an original already has a To-Do, and reports it on the cards', async () => {
    const postJson = vi.fn();
    const { store } = makeStore([record('a', { todo_id: 'todo-1' }), record('b')], postJson);
    await store.combine(['a', 'b'], null);
    expect(postJson).not.toHaveBeenCalled();
    expect(store.proposals.every((p) => p.combinedIntoId === null)).toBe(true);
    const dtos = store.buildDtos() as Array<{ id: string; lastError: string | null }>;
    expect(dtos.every((dto) => typeof dto.lastError === 'string' && dto.lastError.length > 0)).toBe(true);
  });

  it('ignores a single selection and an unknown id', async () => {
    const postJson = vi.fn();
    const { store } = makeStore([record('a'), record('b')], postJson);
    await store.combine(['a'], null);
    await store.combine(['a', 'missing'], null);
    await store.combine(['a', 'a'], null);
    expect(postJson).not.toHaveBeenCalled();
  });

  it('leaves the list unchanged and reports the backend error when the request fails', async () => {
    const postJson = vi.fn(async () => {
      throw new Error('Those suggested actions can no longer be combined.');
    });
    const { store } = makeStore([record('a'), record('b')], postJson);
    await store.combine(['a', 'b'], null);
    expect(store.proposals.map((p) => p.id)).toEqual(['a', 'b']);
    expect(store.proposals.every((p) => p.combinedIntoId === null)).toBe(true);
    const dtos = store.buildDtos() as Array<{ lastError: string | null }>;
    expect(dtos[0].lastError).toBe('Those suggested actions can no longer be combined.');
  });

  it('sends one request when the same combination is requested twice before the first finishes', async () => {
    let release: (value: unknown) => void = () => undefined;
    const postJson = vi.fn(() => new Promise((resolve) => { release = resolve; }));
    const { store } = makeStore([record('a'), record('b')], postJson);
    const first = store.combine(['a', 'b'], null);
    await store.combine(['a', 'b'], null);
    release(wire('combined-1', { combined_from_ids: ['a', 'b'] }));
    await first;
    expect(postJson).toHaveBeenCalledTimes(1);
  });

  it('cannot add a combined original in bulk', async () => {
    const postJson = vi.fn(async () => wire('combined-1', { combined_from_ids: ['a', 'b'] }));
    const { store } = makeStore([record('a'), record('b')], postJson);
    await store.combine(['a', 'b'], null);
    const eligible = store.activeProposals.filter((p) => p.combinedIntoId === null);
    expect(eligible.map((p) => p.id)).toEqual(['combined-1']);
  });
});

describe('MeetingProposalStore.split', () => {
  it('removes the combination and restores the originals', async () => {
    const postJson = vi.fn(async () => ({ combined_id: 'combined-1', restored_ids: ['a', 'b'] }));
    const { store } = makeStore([
      record('combined-1', { combined_from_ids: ['a', 'b'] }),
      record('a', { combined_into_id: 'combined-1' }),
      record('b', { combined_into_id: 'combined-1' }),
    ], postJson);

    await store.split('combined-1');

    expect((postJson.mock.calls[0] as unknown as [string])[0]).toBe('/meetings/meeting-1/analyses/analysis.json/proposals/combined-1/split');
    expect(store.proposals.map((p) => p.id)).toEqual(['a', 'b']);
    expect(store.proposals.every((p) => p.combinedIntoId === null)).toBe(true);
    expect(store.activeProposals.map((p) => p.id)).toEqual(['a', 'b']);
  });

  it('refuses when the combination already has a To-Do', async () => {
    const postJson = vi.fn();
    const { store } = makeStore([
      record('combined-1', { combined_from_ids: ['a', 'b'], todo_id: 'todo-9' }),
      record('a', { combined_into_id: 'combined-1' }),
      record('b', { combined_into_id: 'combined-1' }),
    ], postJson);
    await store.split('combined-1');
    expect(postJson).not.toHaveBeenCalled();
    expect(store.proposals).toHaveLength(3);
  });

  it('keeps the combination and reports the error when the request fails', async () => {
    const postJson = vi.fn(async () => {
      throw new Error('Backend unavailable.');
    });
    const { store } = makeStore([
      record('combined-1', { combined_from_ids: ['a', 'b'] }),
      record('a', { combined_into_id: 'combined-1' }),
      record('b', { combined_into_id: 'combined-1' }),
    ], postJson);
    await store.split('combined-1');
    expect(store.proposals).toHaveLength(3);
    expect((store.buildDtos() as Array<{ id: string; lastError: string | null }>)[0].lastError).toBe('Backend unavailable.');
  });

  it('ignores an ordinary proposal', async () => {
    const postJson = vi.fn();
    const { store } = makeStore([record('a'), record('b')], postJson);
    await store.split('a');
    expect(postJson).not.toHaveBeenCalled();
  });
});
