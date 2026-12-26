import { describe, expect, it } from 'vitest';
import { CHECKLIST_FACT_LABELS, TODO_FACT_LABELS, checklistFacts, factWordLabel, todoFacts } from '../../../../shared/graph/recordFacts';

describe('recordFacts', () => {
  it('lists every checklist fact in the backend catalog order, and leaves out empty ones', () => {
    const full = checklistFacts({
      created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-02T10:00:00Z', status: 'waiting_user', required: true, waiting_on: 'Pick a time',
      recheck_at: '2026-12-09T10:00:00Z', origin: 'agent', done_basis: 'inferred', archived_at: '2026-12-03T10:00:00Z',
    });
    expect(full.map(field => field.label)).toEqual([...CHECKLIST_FACT_LABELS]);
    expect(full.find(field => field.key === 'status')?.value).toBe('Needs your input');
    expect(full.find(field => field.key === 'origin')?.value).toBe('Basil');
    expect(full.find(field => field.key === 'done_basis')?.value).toBe('Marked done by Basil from what it could see');
    const sparse = checklistFacts({
      created_at: '2026-12-01T10:00:00Z', updated_at: null, status: 'pending', required: false, waiting_on: '', recheck_at: null, origin: 'user', done_basis: '', archived_at: null,
    });
    expect(sparse.map(field => field.label)).toEqual(['Created', 'Status', 'Required', 'Added by']);
  });

  it('lists every To-Do fact in the backend catalog order', () => {
    const facts = todoFacts({
      created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-02T10:00:00Z', completed_at: '2026-12-03T10:00:00Z', due_at: '2026-12-09T10:00:00Z',
      status: 'completed', priority: 'high', responsibility: 'user',
    });
    expect(facts.map(field => field.label)).toEqual([...TODO_FACT_LABELS]);
  });

  it('writes stored values as the words each record screen uses, the same words the backend writes', () => {
    const statuses = { pending: 'To do', in_progress: 'In progress', waiting_user: 'Needs your input', waiting_external: 'Waiting on someone else', done: 'Done', dropped: 'Dropped' };
    for (const [stored, shown] of Object.entries(statuses)) {
      const [status] = checklistFacts({ created_at: null, updated_at: null, status: stored, required: false, waiting_on: '', recheck_at: null, origin: '', done_basis: '', archived_at: null });
      expect(status?.value).toBe(shown);
    }
    const facts = todoFacts({ created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-02T10:00:00Z', status: 'ready_for_review', priority: 'high', responsibility: 'unspecified' });
    expect(facts.filter(field => ['Status', 'Priority', 'Responsibility'].includes(field.label)).map(field => field.value)).toEqual(['Ready for review', 'High', 'Unspecified']);
  });

  it('never shows a raw machine word, and leaves a free-text finish note as written', () => {
    expect(factWordLabel({}, 'some_new_status')).toBe('Some new status');
    expect(factWordLabel({}, '')).toBe('');
    expect(factWordLabel({ inferred: 'x' }, 'Linked to shared checklist item in Trip', true)).toBe('Linked to shared checklist item in Trip');
  });
});
