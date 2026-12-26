// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChecklistDecision, ChecklistProposal } from '../../services/checklistApi';
import type { WSEvent } from '../../types';
import { makeChecklistItem, makeChecklistSnapshot } from './checklistTestData';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const api = vi.hoisted(() => ({
  getChecklist: vi.fn(),
  getChecklistItemLog: vi.fn(),
  addChecklistItem: vi.fn(),
  updateChecklistItem: vi.fn(),
  archiveChecklistItem: vi.fn(),
  closeChecklist: vi.fn(),
  saveChecklistNotes: vi.fn(),
  offerChecklistItemAsTodo: vi.fn(),
  stageChecklistDecision: vi.fn(),
  unstageChecklistDecision: vi.fn(),
  submitChecklistDecisions: vi.fn(),
  revertChecklistDecisions: vi.fn(),
}));
vi.mock('../../services/api', () => ({ isApiReady: () => true }));
vi.mock('../../services/checklistApi', () => ({
  ...api,
  isChecklistConflict: (error: unknown) => error instanceof Error && /\(409\)$/.test(error.message),
}));
vi.mock('../../services/websocket', () => ({
  wsManager: { subscribe: () => () => {}, onConnect: () => () => {} } satisfies { subscribe: (handler: (event: WSEvent) => void) => () => void; onConnect: (handler: () => void) => () => void },
}));
vi.mock('../MarkdownRenderer', () => ({ default: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div> }));

import ChecklistRailPill from './ChecklistRailPill';
import ChecklistWindow from './ChecklistWindow';
import { resetChecklistStoreForTests } from '../../store/checklistStore';
import { openChecklistWindow, resetChecklistViewForTests, setDecisionsLayout, setDecisionsPresentation } from '../../store/checklistViewStore';
import DecisionsDock from './DecisionsDock';

function proposal(overrides: Partial<ChecklistProposal> = {}): ChecklistProposal {
  return {
    prompt: 'Send this reply to Dana?',
    input_type: 'yes_no',
    options: [],
    allow_multiple: false,
    details_markdown: 'Hi Dana, Thursday works for me.',
    suggested: { selected: ['Yes'], text: '' },
    revision: 1,
    proposed_at: '2026-11-03 09:00:00',
    proposed_by_task_id: 'root-1',
    ...overrides,
  };
}

function decision(overrides: Partial<ChecklistDecision> = {}): ChecklistDecision {
  return { state: 'staged', answer: { selected: ['Yes'], text: '' }, proposal_revision: 1, decided_at: '2026-11-03 09:05:00', ...overrides };
}

const reply = (overrides = {}) => makeChecklistItem({ id: 'reply', title: 'Reply to Dana', status: 'waiting_user', waiting_on: 'Send this reply to Dana?', proposal: proposal(), sort_order: 0, ...overrides });
const archive = (overrides = {}) => makeChecklistItem({
  id: 'archive', title: 'Archive newsletter', status: 'waiting_user', sort_order: 1,
  proposal: proposal({ prompt: 'Archive it?', details_markdown: '' }), ...overrides,
});
const withDecisions = (items: ReturnType<typeof makeChecklistItem>[]) => {
  const snapshot = makeChecklistSnapshot(items);
  return { ...snapshot, counts: { ...snapshot.counts, decisions_open: items.filter(item => item.proposal && item.decision?.state !== 'submitted').length } };
};

describe('checklist decisions', () => {
  let container: HTMLDivElement;
  let root: Root;
  const deliver = vi.fn();

  beforeEach(() => {
    resetChecklistStoreForTests();
    resetChecklistViewForTests();
    Object.values(api).forEach(mock => mock.mockReset());
    deliver.mockReset().mockResolvedValue(undefined);
    api.getChecklistItemLog.mockResolvedValue({ item_id: 'reply', events: [], captured: [] });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = async (node: React.ReactNode) => {
    await act(async () => { root.render(node); });
  };
  // Hidden copies of the open cards are laid out only to be measured, so a reader can neither see nor reach them, and a test that looks at what the reader sees must not count them.
  const onScreen = (node: Element) => !node.closest('.decisions__measure');
  const q = <T extends Element>(selector: string) => Array.from(container.querySelectorAll(selector)).find(onScreen) as T ?? null;
  const qa = (selector: string) => Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(onScreen);
  const button = (label: string, scope: ParentNode = container) => Array.from(scope.querySelectorAll('button')).filter(onScreen).find(node => node.textContent === label || node.querySelector('.checkpoint-choice-title')?.textContent === label) as HTMLButtonElement;
  const click = async (element: Element) => {
    await act(async () => { (element as HTMLElement).click(); });
  };
  const openWindow = async (items: ReturnType<typeof makeChecklistItem>[], props: { deliver?: typeof deliver | null } = {}) => {
    setDecisionsPresentation('window');
    api.getChecklist.mockResolvedValue(withDecisions(items));
    await render(<ChecklistWindow rootTaskId="root-1" deliverDecisions={props.deliver === null ? undefined : deliver} />);
    await act(async () => { openChecklistWindow('root-1'); });
  };
  const handledToggle = () => q<HTMLButtonElement>('.decisions-handled__toggle');
  const openHandled = async () => { await click(handledToggle()); };
  const card = (title: string) => qa('.decision-card').find(node => node.querySelector('.decision-card__title')?.textContent === title)!;

  it('shows why the user decides, one line under the question, and nothing for a card raised before that field existed', async () => {
    await openWindow([
      reply({ proposal: proposal({ why_user_decides: 'This sends a message to Dana in your name.' }) }),
      archive(),
    ]);

    expect(card('Reply to Dana').querySelector('.decision-card__reason')?.textContent).toBe('This sends a message to Dana in your name.');
    expect(card('Reply to Dana').querySelector('.decision-card__prompt')?.nextElementSibling?.className).toBe('decision-card__reason');
    expect(card('Archive newsletter').querySelector('.decision-card__reason')).toBeNull();
  });

  it('dismisses a decision by dropping its checklist item, and the card then offers to bring it back', async () => {
    api.updateChecklistItem.mockResolvedValue({ item: reply({ status: 'dropped', revision: 2 }), changed: true });
    await openWindow([reply(), archive()]);
    api.getChecklist.mockResolvedValue(withDecisions([reply({ status: 'dropped', revision: 2 }), archive()]));

    await click(button('Dismiss', card('Reply to Dana')));

    expect(api.updateChecklistItem).toHaveBeenCalledWith('root-1', 'reply', { status: 'dropped', expected_revision: 1 });
    expect(qa('.decision-card__title').map(node => node.textContent)).toEqual(['Archive newsletter']);
    expect(q('.decisions-handled__summary').textContent).toBe('1 dismissed');
    await openHandled();
    expect(card('Reply to Dana').querySelector('.decision-card__tag')?.textContent).toBe('Dismissed');
    expect(button('Dismiss', card('Reply to Dana'))).toBeUndefined();
    expect(button('Ask me again', card('Reply to Dana'))).toBeDefined();
    expect(button('Dismiss', card('Archive newsletter'))).toBeDefined();
  });

  it('offers Dismiss on a staged decision too, and brings a dismissed one back as waiting for the reader', async () => {
    api.updateChecklistItem.mockResolvedValue({ item: reply(), changed: true });
    await openWindow([reply({ decision: decision() })]);
    expect(button('Dismiss', card('Reply to Dana'))).toBeDefined();

    api.getChecklist.mockResolvedValue(withDecisions([reply({ status: 'dropped', revision: 2, decision: decision() })]));
    await click(button('Dismiss', card('Reply to Dana')));
    await openHandled();
    await click(button('Ask me again', card('Reply to Dana')));

    expect(api.updateChecklistItem).toHaveBeenLastCalledWith('root-1', 'reply', { status: 'waiting_user', expected_revision: 2 });
  });

  it('keeps the decision open and shows the error when the dismissal fails', async () => {
    api.updateChecklistItem.mockRejectedValue(new Error('The item changed (409)'));
    api.getChecklist.mockResolvedValue(withDecisions([reply()]));
    await openWindow([reply()]);

    await click(button('Dismiss', card('Reply to Dana')));

    expect(q('.checklist-window__message')?.textContent).toContain('changed');
    expect(card('Reply to Dana').querySelector('.decision-card__tag')?.textContent).toBe('Needs your answer');
  });

  describe('handled decisions', () => {
    const sent = (id: string, title: string, order: number, updated: string) => reply({
      id, title, sort_order: order, updated_at: updated, decision: decision({ state: 'submitted' }),
    });
    const done = (id: string, title: string, order: number, updated: string) => reply({ id, title, sort_order: order, updated_at: updated, status: 'done' });
    const dismissed = (id: string, title: string, order: number, updated: string) => reply({ id, title, sort_order: order, updated_at: updated, status: 'dropped' });

    it('folds sent, done and dismissed decisions away under one header that counts them by kind', async () => {
      await openWindow([
        archive({ sort_order: 0 }),
        sent('s1', 'Sent one', 1, '2026-11-03 10:00:00'),
        sent('s2', 'Sent two', 2, '2026-11-03 10:01:00'),
        done('d1', 'Done one', 3, '2026-11-03 10:02:00'),
        dismissed('x1', 'Dismissed one', 4, '2026-11-03 10:03:00'),
      ]);

      expect(qa('.decision-card__title').map(node => node.textContent)).toEqual(['Archive newsletter']);
      expect(q('.decisions-handled__count').textContent).toBe('4');
      expect(q('.decisions-handled__summary').textContent).toBe('2 sent, 1 done, 1 dismissed');
      expect(handledToggle().getAttribute('aria-label')).toBe('Show handled decisions');
      expect(q('.decisions-handled__body')).toBeNull();
    });

    it('opens to the most recently touched first, and folds again', async () => {
      await openWindow([
        archive({ sort_order: 0 }),
        sent('s1', 'Sent first', 1, '2026-11-03 10:00:00'),
        done('d1', 'Done later', 2, '2026-11-03 10:05:00'),
      ]);

      await openHandled();
      expect(handledToggle().getAttribute('aria-label')).toBe('Hide handled decisions');
      expect(qa('.decisions-handled .decision-card__title').map(node => node.textContent)).toEqual(['Done later', 'Sent first']);

      await openHandled();
      expect(handledToggle().getAttribute('aria-label')).toBe('Show handled decisions');
    });

    it('stays open or folded as the reader left it when the panel is drawn again', async () => {
      await openWindow([archive({ sort_order: 0 }), sent('s1', 'Sent one', 1, '2026-11-03 10:00:00')]);
      await openHandled();

      await act(async () => { root.unmount(); });
      root = createRoot(container);
      await render(<ChecklistWindow rootTaskId="root-1" deliverDecisions={deliver} />);
      await act(async () => { openChecklistWindow('root-1'); });

      expect(handledToggle().getAttribute('aria-label')).toBe('Hide handled decisions');
    });

    it('draws only the most recent twenty handled decisions at first, and twenty more each time the reader asks', async () => {
      const many = Array.from({ length: 45 }, (_, index) => sent(`s${index}`, `Sent ${String(index).padStart(2, '0')}`, index + 1, `2026-11-03 10:${String(index).padStart(2, '0')}:00`));
      await openWindow([archive({ sort_order: 0 }), ...many]);
      await openHandled();

      const titles = () => qa('.decisions-handled .decision-card__title').map(node => node.textContent);
      expect(q('.decisions-handled__count').textContent).toBe('45');
      expect(titles()).toHaveLength(20);
      expect(titles()[0]).toBe('Sent 44');
      expect(titles()[19]).toBe('Sent 25');
      expect(q('.decisions-handled__older-count').textContent).toBe('25 older not shown');

      await click(q('[aria-label="Show 20 older handled decisions"]'));
      expect(titles()).toHaveLength(40);
      expect(q('.decisions-handled__older-count').textContent).toBe('5 older not shown');

      await click(q('[aria-label="Show 5 older handled decisions"]'));
      expect(titles()).toHaveLength(45);
      expect(q('.decisions-handled__older')).toBeNull();
    });

    it('shows no handled header when nothing is handled', async () => {
      await openWindow([reply(), archive()]);

      expect(q('.decisions-handled')).toBeNull();
    });

    it('moves a card under Handled when it is sent, and the open count and staged bar leave it out', async () => {
      await openWindow([reply({ decision: decision() }), archive()]);
      expect(q('.decision-submit-bar').textContent).toContain('1 staged');
      api.getChecklist.mockResolvedValue(withDecisions([reply({ decision: decision({ state: 'submitted' }), updated_at: '2026-11-03 11:00:00' }), archive()]));
      api.submitChecklistDecisions.mockResolvedValue({ messages: [{ text: 'sent', item_ids: ['reply'] }], skipped: [] });

      await click(button('Submit staged answer', q('.decision-submit-bar')));

      expect(qa('.decision-card__title').map(node => node.textContent)).toEqual(['Archive newsletter']);
      expect(q('.decisions-handled__summary').textContent).toBe('1 sent');
      expect(q('.decision-submit-bar')).toBeNull();
    });
  });

  it('shows no Decisions tab when no item carries a proposal', async () => {
    await openWindow([makeChecklistItem({ id: 'plain', title: 'Plain item' })]);
    expect(q('#checklist-tab-decisions')).toBeNull();
  });

  it('adds a Decisions tab with the open count and opens on it when decisions are waiting', async () => {
    await openWindow([reply(), archive(), makeChecklistItem({ id: 'plain', title: 'Plain item', sort_order: 2 })]);

    expect(q('#checklist-tab-decisions').textContent).toBe('Decisions 2');
    expect(q('#checklist-tab-decisions').getAttribute('aria-selected')).toBe('true');
    expect(qa('.decision-card__title').map(node => node.textContent)).toEqual(['Reply to Dana', 'Archive newsletter']);
  });

  it('starts every card unanswered, offers the suggestion without applying it, and keeps Stage disabled until an answer is chosen', async () => {
    await openWindow([reply()]);
    const first = card('Reply to Dana');

    expect(first.textContent).toContain('Send this reply to Dana?');
    // The suggestion is marked on the option itself, softly, with the word Suggested, and nothing is selected.
    expect(qa('.checkpoint-choice-card.suggested').map(node => node.textContent)).toEqual(['YesSuggested']);
    expect(first.querySelector('.decision-card__suggestion')).toBeNull();
    expect(qa('.checkpoint-choice-card.selected')).toHaveLength(0);
    expect(button('Stage answer', first).disabled).toBe(true);
    expect(button('Submit now', first).disabled).toBe(true);

    // Clicking the marked option accepts it: it becomes the selected option and keeps its Suggested note.
    await click(qa('.checkpoint-choice-card.suggested')[0]);
    expect(qa('.checkpoint-choice-card.selected').map(node => node.textContent)).toEqual(['YesSuggested']);
    expect(button('Stage answer', first).disabled).toBe(false);
  });

  it('stops marking the suggestion as soon as the reader picks or types anything else, and marks it again when the card is emptied', async () => {
    await openWindow([reply({ proposal: proposal({ options: ['Yes', 'No'], suggested: { selected: ['Yes'], text: '' } }) })]);
    const first = card('Reply to Dana');
    const options = () => qa('.checkpoint-choice-card');

    await click(options().find(node => node.textContent === 'No')!);
    expect(qa('.checkpoint-choice-card.suggested')).toHaveLength(0);
    expect(qa('.checkpoint-choice-suggested')).toHaveLength(0);

    await click(options().find(node => node.textContent === 'No')!);
    expect(qa('.checkpoint-choice-card.suggested').map(node => node.textContent)).toEqual(['YesSuggested']);

    const field = first.querySelector('textarea')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(field, 'Maybe Friday');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(qa('.checkpoint-choice-card.suggested')).toHaveLength(0);
  });

  it('offers a typed suggestion as one line above the answer controls, which fills the answer when clicked and goes away when the reader types something else', async () => {
    await openWindow([reply({ proposal: proposal({ input_type: 'text', options: [], suggested: { selected: [], text: 'Thursday at 3' }, details_markdown: '' }) })]);
    const first = card('Reply to Dana');

    const line = first.querySelector<HTMLButtonElement>('.decision-card__suggestion')!;
    expect(line.textContent).toBe('SuggestedThursday at 3');
    expect(first.querySelector('textarea')!.value).toBe('');

    await click(line);
    expect(first.querySelector('textarea')!.value).toBe('Thursday at 3');
    expect(first.querySelector('.decision-card__suggestion')?.classList.contains('is-accepted')).toBe(true);

    const field = first.querySelector('textarea')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(field, 'Friday instead');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(first.querySelector('.decision-card__suggestion')).toBeNull();
  });

  it('shows the proposed draft as markdown that the reader can hide', async () => {
    await openWindow([reply()]);

    expect(q('[data-testid="markdown"]').textContent).toBe('Hi Dana, Thursday works for me.');
    const summary = Array.from(container.querySelectorAll('.checkpoint-details-summary')).find(node => node.textContent === 'Hide what Basil proposed')!;
    expect(summary.getAttribute('aria-expanded')).toBe('true');
    await click(summary);
    expect(summary.getAttribute('aria-expanded')).toBe('false');
    expect(summary.textContent).toBe('Show what Basil proposed');
    expect(q('.checkpoint-details .basil-collapsible-region').hasAttribute('inert')).toBe(true);
  });

  it('always offers an Other field, and a typed answer alone is enough to stage or send', async () => {
    api.stageChecklistDecision.mockResolvedValue({ item: reply({ decision: decision() }) });
    await openWindow([reply({ revision: 4, proposal: proposal({ revision: 3 }) })]);
    const first = card('Reply to Dana');
    const field = first.querySelector('textarea')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;

    expect(first.querySelector('label.checkpoint-clarification-label')!.textContent).toBe('Other');
    expect(button('Stage answer', first).disabled).toBe(true);
    await act(async () => {
      setter.call(field, 'Yes, but make it Friday');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(button('Stage answer', first).disabled).toBe(false);
    expect(button('Submit now', first).disabled).toBe(false);

    await click(button('Stage answer', first));
    expect(api.stageChecklistDecision).toHaveBeenCalledWith('root-1', 'reply', { proposal_revision: 3, answer: { selected: [], text: 'Yes, but make it Friday' }, expected_revision: 4 });
  });

  it('draws decision actions as icon buttons and no text buttons', async () => {
    await openWindow([reply()]);

    const labels = qa('.decision-card button.decision-btn');
    expect(labels.length).toBeGreaterThan(0);
    expect(qa('.decision-card .checklist-button')).toHaveLength(0);
    expect(labels.every(node => node.querySelector('svg') !== null)).toBe(true);
  });

  it('stages the shown answer with Command-Return from anywhere on the card, and does nothing without an answer', async () => {
    api.stageChecklistDecision.mockResolvedValue({ item: reply({ decision: decision() }) });
    await openWindow([reply()]);
    const first = card('Reply to Dana');
    const press = async (target: Element, init: KeyboardEventInit) => {
      await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })); });
    };

    await press(first.querySelector('textarea')!, { metaKey: true });
    expect(api.stageChecklistDecision).not.toHaveBeenCalled();

    await click(Array.from(first.querySelectorAll('.checkpoint-choice-card')).find(node => node.querySelector('.checkpoint-choice-title')?.textContent === 'Yes')!);
    await press(first.querySelector('textarea')!, {});
    expect(api.stageChecklistDecision).not.toHaveBeenCalled();

    await press(first.querySelector('textarea')!, { metaKey: true });
    expect(api.stageChecklistDecision).toHaveBeenCalledTimes(1);
    expect(api.stageChecklistDecision).toHaveBeenCalledWith('root-1', 'reply', expect.objectContaining({ answer: { selected: ['Yes'], text: '' } }));
  });

  it('moves focus to the card when a choice is picked, so Command-Return stages it without clicking into the Other box', async () => {
    api.stageChecklistDecision.mockResolvedValue({ item: reply({ decision: decision() }) });
    await openWindow([reply()]);
    const first = card('Reply to Dana');
    expect(first.getAttribute('tabindex')).toBe('-1');

    await click(Array.from(first.querySelectorAll('.checkpoint-choice-card')).find(node => node.querySelector('.checkpoint-choice-title')?.textContent === 'Yes')!);
    expect(document.activeElement).toBe(first);

    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true })); });
    expect(api.stageChecklistDecision).toHaveBeenCalledWith('root-1', 'reply', expect.objectContaining({ answer: { selected: ['Yes'], text: '' } }));
  });

  it('leaves focus in the Other box when a choice is picked while typing there', async () => {
    await openWindow([reply()]);
    const first = card('Reply to Dana');
    const other = first.querySelector('textarea')!;
    other.focus();

    await click(Array.from(first.querySelectorAll('.checkpoint-choice-card')).find(node => node.querySelector('.checkpoint-choice-title')?.textContent === 'Yes')!);

    expect(document.activeElement).toBe(other);
  });

  it('stages an answer against the proposal revision and the item revision', async () => {
    api.stageChecklistDecision.mockResolvedValue({ item: reply({ decision: decision() }) });
    await openWindow([reply({ revision: 4, proposal: proposal({ revision: 3 }) })]);
    const first = card('Reply to Dana');

    await click(Array.from(first.querySelectorAll('.checkpoint-choice-card')).find(node => node.querySelector('.checkpoint-choice-title')?.textContent === 'Yes')!);
    await click(button('Stage answer', first));

    expect(api.stageChecklistDecision).toHaveBeenCalledWith('root-1', 'reply', { proposal_revision: 3, answer: { selected: ['Yes'], text: '' }, expected_revision: 4 });
    expect(api.getChecklist).toHaveBeenCalledTimes(2);
  });

  it('shows a staged answer with a floating submit bar, and submits every staged answer together through one delivery', async () => {
    api.submitChecklistDecisions.mockResolvedValue({ messages: [{ text: 'combined message', item_ids: ['reply', 'archive'] }], skipped: [] });
    await openWindow([reply({ decision: decision() }), archive({ decision: decision({ answer: { selected: ['No'], text: '' } }) })]);

    expect(q('.decision-submit-bar').textContent).toContain('2 staged');
    expect(qa('.decision-card.is-staged')).toHaveLength(2);
    await click(button('Submit 2 staged answers'));

    expect(api.submitChecklistDecisions).toHaveBeenCalledWith('root-1', ['reply', 'archive']);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledWith('combined message', ['reply', 'archive']);
    expect(api.revertChecklistDecisions).not.toHaveBeenCalled();
  });

  it('returns decisions to staged and says so when delivery fails', async () => {
    api.submitChecklistDecisions.mockResolvedValue({ messages: [{ text: 'combined message', item_ids: ['reply'] }], skipped: [] });
    api.revertChecklistDecisions.mockResolvedValue({ reverted: ['reply'], skipped: [] });
    deliver.mockRejectedValue(new Error('Basil is offline'));
    await openWindow([reply({ decision: decision() })]);

    await click(button('Submit staged answer'));

    expect(api.revertChecklistDecisions).toHaveBeenCalledWith('root-1', ['reply']);
    expect(q('.checklist-window__message').textContent).toContain('staged again');
  });

  it('stages and then submits one card with Submit now', async () => {
    api.stageChecklistDecision.mockResolvedValue({ item: reply({ decision: decision() }) });
    api.submitChecklistDecisions.mockResolvedValue({ messages: [{ text: 'just one', item_ids: ['reply'] }], skipped: [] });
    await openWindow([reply(), archive()]);
    const first = card('Reply to Dana');

    await click(Array.from(first.querySelectorAll('.checkpoint-choice-card')).find(node => node.querySelector('.checkpoint-choice-title')?.textContent === 'No')!);
    await click(button('Submit now', first));

    expect(api.stageChecklistDecision).toHaveBeenCalledWith('root-1', 'reply', expect.objectContaining({ answer: { selected: ['No'], text: '' } }));
    expect(api.submitChecklistDecisions).toHaveBeenCalledWith('root-1', ['reply']);
    expect(deliver).toHaveBeenCalledWith('just one', ['reply']);
  });

  it('cannot send without a delivery path but can still stage', async () => {
    await openWindow([reply({ decision: decision() })], { deliver: null });

    expect(button('Submit staged answer').disabled).toBe(true);
    expect(q('.decision-submit-bar__hint').textContent).toContain('cannot take decisions');
    expect(button('Submit now', card('Reply to Dana')).disabled).toBe(true);
  });

  it('flags a replaced proposal, drops its staged answer out of the submit bar, and asks for a new answer', async () => {
    await openWindow([reply({ decision: decision({ proposal_revision: 1 }), proposal: proposal({ revision: 2 }) })]);

    expect(q('.decision-card__notice').textContent).toContain('Basil replaced this proposal');
    expect(q('.decision-submit-bar')).toBeNull();
    expect(qa('.checkpoint-choice-card.selected')).toHaveLength(0);
  });

  it('removes a staged answer and returns a sent one to staged', async () => {
    api.unstageChecklistDecision.mockResolvedValue({ item: reply(), changed: true });
    api.revertChecklistDecisions.mockResolvedValue({ reverted: ['archive'], skipped: [] });
    await openWindow([reply({ decision: decision() }), archive({ decision: decision({ state: 'submitted' }) })]);

    await click(button('Remove staged answer', card('Reply to Dana')));
    expect(api.unstageChecklistDecision).toHaveBeenCalledWith('root-1', 'reply');

    await openHandled();
    expect(card('Archive newsletter').textContent).toContain('You sent: Yes');
    await click(button('Return to staged', card('Archive newsletter')));
    expect(api.revertChecklistDecisions).toHaveBeenCalledWith('root-1', ['archive']);
  });

  it('shows a conflict as a message about Basil having changed the item', async () => {
    api.stageChecklistDecision.mockRejectedValue(new Error('API PUT /x failed (409)'));
    await openWindow([reply()]);
    const first = card('Reply to Dana');

    await click(Array.from(first.querySelectorAll('.checkpoint-choice-card')).find(node => node.querySelector('.checkpoint-choice-title')?.textContent === 'Yes')!);
    await click(button('Stage answer', first));

    expect(q('.checklist-window__message').textContent).toContain('Basil changed this while you were answering');
  });

  it('answers a selection proposal with several options and a text proposal with typed text', async () => {
    const multi = reply({ id: 'multi', title: 'Pick slots', proposal: proposal({ prompt: 'Which slots?', input_type: 'selection', options: ['Tue', 'Wed', 'Thu'], allow_multiple: true, suggested: { selected: [], text: '' }, details_markdown: '' }) });
    const typed = archive({ id: 'typed', title: 'Write back', proposal: proposal({ prompt: 'What should I say?', input_type: 'text', suggested: { selected: [], text: '' }, details_markdown: '' }) });
    api.stageChecklistDecision.mockResolvedValue({ item: multi });
    await openWindow([multi, typed]);

    const slots = card('Pick slots');
    await click(Array.from(slots.querySelectorAll('.checkpoint-choice-card')).find(node => node.querySelector('.checkpoint-choice-title')?.textContent === 'Tue')!);
    await click(Array.from(slots.querySelectorAll('.checkpoint-choice-card')).find(node => node.querySelector('.checkpoint-choice-title')?.textContent === 'Thu')!);
    await click(button('Stage answer', slots));
    expect(api.stageChecklistDecision).toHaveBeenCalledWith('root-1', 'multi', expect.objectContaining({ answer: { selected: ['Tue', 'Thu'], text: '' } }));

    const field = card('Write back').querySelector('textarea')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(field, 'Thursday works');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(button('Stage answer', card('Write back')).disabled).toBe(false);
  });

  describe('things that leave', () => {
    /** jsdom has no stylesheet, so a region reports no transition and closes at once. This makes every collapsible region report one that does not end until the test ends it. */
    const holdRegionsClosing = () => {
      const original = window.getComputedStyle;
      const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element, pseudo?: string | null) => {
        const style = original(element, pseudo);
        if (!(element instanceof HTMLElement) || !element.classList.contains('basil-collapsible-region')) return style;
        return new Proxy(style, {
          get: (target, property) => (property === 'transitionDuration' ? '0.4s' : property === 'transitionDelay' ? '0s' : Reflect.get(target, property)),
        });
      });
      return () => spy.mockRestore();
    };
    const endHeightTransition = (region: Element) => {
      region.dispatchEvent(Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'height' }));
    };

    it('keeps the staged bar on screen with its last count while it closes, then removes it', async () => {
      await openWindow([reply({ decision: decision() }), archive()]);
      expect(q('.decisions__submit-region')).not.toBeNull();
      const release = holdRegionsClosing();
      try {
        api.getChecklist.mockResolvedValue(withDecisions([reply({ decision: decision({ state: 'submitted' }), updated_at: '2026-11-03 11:00:00' }), archive()]));
        api.submitChecklistDecisions.mockResolvedValue({ messages: [{ text: 'sent', item_ids: ['reply'] }], skipped: [] });

        await click(button('Submit staged answer', q('.decision-submit-bar')));

        const region = q('.decisions__submit-region');
        expect(region).not.toBeNull();
        expect(region.hasAttribute('inert')).toBe(true);
        expect(region.textContent).toContain('1 staged');
        await act(async () => { endHeightTransition(region); });
        expect(q('.decisions__submit-region')).toBeNull();
      } finally {
        release();
      }
    });

    it('keeps the dock in the request, inert and showing what it last showed, while it closes after the last open decision is handled', async () => {
      api.updateChecklistItem.mockResolvedValue({ item: reply({ status: 'dropped', revision: 2 }), changed: true });
      api.getChecklist.mockResolvedValue(withDecisions([reply()]));
      await render(<DecisionsDock rootTaskId="root-1" deliverDecisions={deliver} />);
      const release = holdRegionsClosing();
      try {
        api.getChecklist.mockResolvedValue(withDecisions([reply({ status: 'dropped', revision: 2 })]));

        await click(button('Dismiss', card('Reply to Dana')));

        const region = q('.decisions-dock-region');
        expect(region).not.toBeNull();
        expect(region.hasAttribute('inert')).toBe(true);
        expect(region.querySelector('.decision-card__title')?.textContent).toBe('Reply to Dana');
        await act(async () => { endHeightTransition(region); });
        expect(q('.decisions-dock-region')).toBeNull();
      } finally {
        release();
      }
    });

    it('ticks the rail badge over when a decision is handled, and keeps it closing under the pill when the last one is', async () => {
      // The server leaves dropped items out of the open-decision count, which the shared test snapshot does not, so the count is set here.
      const counted = (items: ReturnType<typeof makeChecklistItem>[], open: number) => {
        const snapshot = withDecisions(items);
        return { ...snapshot, counts: { ...snapshot.counts, decisions_open: open } };
      };
      api.updateChecklistItem.mockResolvedValue({ item: reply({ status: 'dropped', revision: 2 }), changed: true });
      // A plain item keeps the pill itself on screen after the last decision goes, so only the badge closes.
      const plain = makeChecklistItem({ id: 'plain', title: 'Plain item' });
      api.getChecklist.mockResolvedValue(counted([reply(), archive(), plain], 2));
      await render(<><ChecklistRailPill rootTaskId="root-1" /><DecisionsDock rootTaskId="root-1" deliverDecisions={deliver} /></>);
      const badge = () => q('.agent-run-rail-checklist-pill__decisions');
      expect(badge().textContent).toBe('2');
      expect(badge().classList.contains('basil-ticked')).toBe(false);

      api.getChecklist.mockResolvedValue(counted([reply({ status: 'dropped', revision: 2 }), archive(), plain], 1));
      await click(button('Dismiss', card('Reply to Dana')));
      expect(badge().textContent).toBe('1');
      expect(badge().classList.contains('basil-ticked')).toBe(true);

      const release = holdRegionsClosing();
      try {
        api.updateChecklistItem.mockResolvedValue({ item: archive({ status: 'dropped', revision: 2 }), changed: true });
        api.getChecklist.mockResolvedValue(counted([reply({ status: 'dropped', revision: 2 }), archive({ status: 'dropped', revision: 2 }), plain], 0));
        await click(button('Dismiss', card('Archive newsletter')));

        const region = q('.agent-run-rail-checklist-pill__decisions-region');
        expect(region).not.toBeNull();
        expect(region.hasAttribute('inert')).toBe(true);
        expect(region.textContent).toBe('1');
        await act(async () => { endHeightTransition(region); });
        expect(q('.agent-run-rail-checklist-pill__decisions-region')).toBeNull();
      } finally {
        release();
      }
    });

    it('keeps the list in the page when no card is left, so the last card has somewhere to fade out', async () => {
      api.updateChecklistItem.mockResolvedValue({ item: reply({ status: 'dropped', revision: 2 }), changed: true });
      await openWindow([reply()]);
      api.getChecklist.mockResolvedValue(withDecisions([reply({ status: 'dropped', revision: 2 })]));

      await click(button('Dismiss', card('Reply to Dana')));

      const list = q('.decisions > .decisions__list');
      expect(list).not.toBeNull();
      expect(list.classList.contains('is-empty')).toBe(true);
      expect(list.getAttribute('aria-hidden')).toBe('true');
      expect(list.children).toHaveLength(0);
    });
  });

  describe('in the request', () => {
    const renderDock = async (items: ReturnType<typeof makeChecklistItem>[]) => {
      api.getChecklist.mockResolvedValue(withDecisions(items));
      await render(<><DecisionsDock rootTaskId="root-1" deliverDecisions={deliver} /><ChecklistWindow rootTaskId="root-1" deliverDecisions={deliver} /></>);
    };

    it('shows the open decisions in the request by default, with no window open', async () => {
      await renderDock([reply(), archive()]);

      expect(q('.checklist-window')).toBeNull();
      expect(q('.decisions-dock__count').textContent).toBe('2 waiting');
      expect(qa('.decisions-dock .decision-card')).toHaveLength(2);
    });

    it('keeps the title, the way through the decisions and every control on one header row, with the view switch left of the window button', async () => {
      setDecisionsLayout('single');
      await renderDock([reply(), archive()]);

      const header = q('.decisions-dock__header');
      const order = Array.from(header.querySelectorAll('.decisions-dock__title, .decisions-dock__count, .decisions-navigator, .decisions-dock__controls button'))
        .map(node => node.className.includes('decisions-dock__title') ? 'title'
          : node.className.includes('decisions-dock__count') ? 'count'
          : node.className.includes('decisions-navigator') ? 'navigator'
          : node.textContent || node.getAttribute('aria-label'));
      expect(order).toEqual(['title', 'count', 'navigator', 'Show decisions as a list', 'Show decisions in the checklist window', 'Hide decisions']);
      expect(q('.decisions-toolbar')).toBeNull();
      expect(qa('.decisions-dock .decisions-navigator')).toHaveLength(1);
    });

    it('folds and unfolds the dock by clicking anywhere on its header, but not at the end of a text selection', async () => {
      await renderDock([reply(), archive()]);
      const folded = () => q('.decisions-dock__collapse').getAttribute('aria-label');
      expect(folded()).toBe('Hide decisions');

      await click(q('.decisions-dock__title'));
      expect(folded()).toBe('Show decisions');
      await click(q('.decisions-dock__count'));
      expect(folded()).toBe('Hide decisions');

      const selection = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'Decisions' } as Selection);
      await click(q('.decisions-dock__title'));
      expect(folded()).toBe('Hide decisions');
      selection.mockRestore();
    });

    it('offers only the switch to the view that is not showing, in the request', async () => {
      await renderDock([reply(), archive()]);
      const dock = q('.decisions-dock');

      expect(button('Show decisions one at a time', dock)).toBeDefined();
      expect(button('Show decisions as a list', dock)).toBeUndefined();
      expect(dock.querySelector('.decisions-navigator')).toBeNull();

      await click(button('Show decisions one at a time', dock));
      expect(button('Show decisions as a list', dock)).toBeDefined();
      expect(button('Show decisions one at a time', dock)).toBeUndefined();
      expect(qa('.decisions-dock .decision-card')).toHaveLength(1);
    });

    it('offers no view switch when there is a single decision', async () => {
      await renderDock([reply()]);

      expect(button('Show decisions one at a time', q('.decisions-dock'))).toBeUndefined();
      expect(button('Show decisions as a list', q('.decisions-dock'))).toBeUndefined();
    });

    it('shows nothing in the request when no decision is open', async () => {
      await renderDock([makeChecklistItem({ id: 'plain', title: 'Plain item' }), reply({ decision: decision({ state: 'submitted' }) })]);

      expect(q('.decisions-dock')).toBeNull();
    });

    it('folds down to its header and opens again', async () => {
      await renderDock([reply()]);

      const toggle = () => q<HTMLButtonElement>('.decisions-dock__collapse');
      expect(toggle().getAttribute('aria-label')).toBe('Hide decisions');
      const fold = () => q('.decisions-dock__fold');
      expect(fold().classList.contains('is-collapsed')).toBe(false);
      await click(toggle());
      // The body stays in place while folded, so that its height can ease to nothing, but nothing in it can be reached.
      expect(fold().classList.contains('is-collapsed')).toBe(true);
      expect(fold().getAttribute('aria-hidden')).toBe('true');
      expect(fold().hasAttribute('inert')).toBe(true);
      expect(toggle().getAttribute('aria-label')).toBe('Show decisions');
      await click(toggle());
      expect(fold().classList.contains('is-collapsed')).toBe(false);
      expect(fold().hasAttribute('inert')).toBe(false);
      expect(fold().getAttribute('aria-hidden')).toBeNull();
      expect(q('.decisions-dock .decision-card')).not.toBeNull();
    });

    it('moves decisions to the window on request and back into the request from the window', async () => {
      await renderDock([reply()]);

      await click(button('Show decisions in the checklist window', q('.decisions-dock')));
      expect(q('.decisions-dock')).toBeNull();
      expect(q('#checklist-tab-decisions').getAttribute('aria-selected')).toBe('true');

      await click(button('Show decisions in the request', q('.checklist-window')));
      expect(q('.checklist-window')).toBeNull();
      expect(qa('.decisions-dock .decision-card')).toHaveLength(1);
    });

    it('opens the window on the items, not the decisions, while decisions are in the request', async () => {
      await renderDock([reply()]);
      await act(async () => { openChecklistWindow('root-1'); });

      expect(q('#checklist-tab-items').getAttribute('aria-selected')).toBe('true');
    });

    it('keeps an answer in progress when decisions move between the page and the window', async () => {
      await renderDock([reply()]);
      const field = q('.decisions-dock textarea') as HTMLTextAreaElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      await act(async () => {
        setter.call(field, 'Friday instead');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });

      await click(button('Show decisions in the checklist window', q('.decisions-dock')));
      expect((q('.checklist-window .decision-card textarea') as HTMLTextAreaElement).value).toBe('Friday instead');
    });
  });

  describe('one at a time', () => {
    const third = () => makeChecklistItem({ id: 'third', title: 'Pick a day', status: 'waiting_user', sort_order: 2, proposal: proposal({ prompt: 'Which day?', details_markdown: '' }) });
    const shownTitles = () => qa('.decision-card__title').map(node => node.textContent);
    const choose = async (label: string) => {
      await click(qa('.checkpoint-choice-card').find(node => node.querySelector('.checkpoint-choice-title')?.textContent === label)!);
    };

    beforeEach(() => setDecisionsLayout('single'));

    describe('actions that float above the staged-answers bar', () => {
      it('marks the list as one-at-a-time so the card actions are pinned, publishes the bar height for them to sit on, and does neither in the list view', async () => {
        await openWindow([reply(), archive()]);

        expect(q<HTMLElement>('.decisions__list').classList.contains('decisions__list--single')).toBe(true);
        expect(q<HTMLElement>('.decisions').style.getPropertyValue('--decisions-footer-offset')).toBe('0px');

        await act(async () => { setDecisionsLayout('list'); });

        expect(q<HTMLElement>('.decisions__list').classList.contains('decisions__list--single')).toBe(false);
      });
    });

    describe('room for the tallest open decision', () => {
      const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
      const heights: Record<string, number> = { 'Reply to Dana': 120, 'Archive newsletter': 300, 'Pick a day': 180 };

      beforeEach(() => {
        // jsdom lays nothing out, so a hidden copy reports the height its title is given above.
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
          configurable: true,
          get(this: HTMLElement) {
            return this.matches('.decisions__measure > .decision-card') ? heights[this.querySelector('.decision-card__title')?.textContent ?? ''] ?? 0 : 0;
          },
        });
      });
      afterEach(() => {
        if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
      });

      const list = () => q<HTMLElement>('.decisions__list');

      it('gives the card on show the height of the tallest open decision, measured from hidden copies the reader cannot reach', async () => {
        await openWindow([reply(), archive(), third()]);

        expect(shownTitles()).toEqual(['Reply to Dana']);
        const copies = Array.from(container.querySelectorAll('.decisions__measure > .decision-card'));
        expect(copies).toHaveLength(3);
        const measuring = container.querySelector('.decisions__measure')!;
        expect(measuring.getAttribute('aria-hidden')).toBe('true');
        expect(measuring.hasAttribute('inert')).toBe(true);
        expect(list().classList.contains('decisions__list--reserved')).toBe(true);
        expect(list().style.minHeight).toBe('300px');
      });

      it('keeps that height while stepping from one decision to the next', async () => {
        await openWindow([reply(), archive(), third()]);

        await click(button('Next decision'));
        expect(shownTitles()).toEqual(['Archive newsletter']);
        expect(list().style.minHeight).toBe('300px');

        await click(button('Next decision'));
        expect(shownTitles()).toEqual(['Pick a day']);
        expect(list().style.minHeight).toBe('300px');
      });

      it('shrinks to the next tallest once the tallest decision is no longer open', async () => {
        api.updateChecklistItem.mockResolvedValue({ item: archive({ status: 'dropped', revision: 2 }), changed: true });
        await openWindow([reply(), archive(), third()]);
        expect(list().style.minHeight).toBe('300px');
        await click(button('Next decision'));
        api.getChecklist.mockResolvedValue(withDecisions([reply(), archive({ status: 'dropped', revision: 2 }), third()]));

        await click(button('Dismiss', card('Archive newsletter')));

        expect(list().style.minHeight).toBe('180px');
      });

      it('reserves nothing, and measures nothing, when only one decision is open', async () => {
        await openWindow([reply()]);

        expect(container.querySelector('.decisions__measure')).toBeNull();
        expect(list().classList.contains('decisions__list--reserved')).toBe(false);
        expect(list().style.minHeight).toBe('');
      });

      it('reserves nothing in the list view, where every card is shown at its own height', async () => {
        setDecisionsLayout('list');
        await openWindow([reply(), archive(), third()]);

        expect(container.querySelector('.decisions__measure')).toBeNull();
        expect(list().style.minHeight).toBe('');
        expect(shownTitles()).toEqual(['Reply to Dana', 'Archive newsletter', 'Pick a day']);
      });
    });

    it('shows one card with its place in the sequence, and a switch back to the list', async () => {
      await openWindow([reply(), archive(), third()]);

      expect(shownTitles()).toEqual(['Reply to Dana']);
      expect(q('.decisions-navigator__position').textContent).toBe('1 of 3');
      expect(button('Previous decision').disabled).toBe(true);
      expect(button('Next decision').disabled).toBe(false);

      expect(button('Show decisions one at a time')).toBeUndefined();
      expect(button('Show decisions as a list')).toBeDefined();

      await click(button('Show decisions as a list'));
      expect(shownTitles()).toEqual(['Reply to Dana', 'Archive newsletter', 'Pick a day']);
      expect(q('.decisions-navigator__position')).toBeNull();
      expect(button('Show decisions as a list')).toBeUndefined();
      expect(button('Show decisions one at a time')).toBeDefined();
    });

    it('moves to the next card that needs an answer after staging, and the staged card stays reachable', async () => {
      api.stageChecklistDecision.mockResolvedValue({ item: reply({ decision: decision() }) });
      await openWindow([reply(), archive(), third()]);
      api.getChecklist.mockResolvedValue(withDecisions([reply({ decision: decision() }), archive(), third()]));

      await choose('Yes');
      await click(button('Stage answer'));

      expect(shownTitles()).toEqual(['Archive newsletter']);
      expect(q('.decisions-navigator__position').textContent).toBe('2 of 3');
      expect(q('.decision-submit-bar').textContent).toContain('1 staged');

      await click(button('Previous decision'));
      expect(shownTitles()).toEqual(['Reply to Dana']);
      expect(qa('.decision-card.is-staged')).toHaveLength(1);
    });

    it('moves on when a card is skipped, and goes back to it with the arrows', async () => {
      await openWindow([reply(), archive()]);

      await click(button('Skip for now'));
      expect(shownTitles()).toEqual(['Archive newsletter']);
      await click(button('Previous decision'));
      expect(shownTitles()).toEqual(['Reply to Dana']);
      expect(button('Stop skipping')).toBeDefined();
    });

    it('sends one card with Submit now and moves on to the next', async () => {
      api.stageChecklistDecision.mockResolvedValue({ item: reply({ decision: decision() }) });
      api.submitChecklistDecisions.mockResolvedValue({ messages: [{ text: 'just one', item_ids: ['reply'] }], skipped: [] });
      await openWindow([reply(), archive()]);
      api.getChecklist.mockResolvedValue(withDecisions([reply({ decision: decision({ state: 'submitted' }) }), archive()]));

      await choose('Yes');
      await click(button('Submit now'));

      expect(deliver).toHaveBeenCalledWith('just one', ['reply']);
      expect(shownTitles()).toEqual(['Archive newsletter']);
      expect(q('.decisions-navigator__position').textContent).toBe('1 of 1');
    });

    it('stays on the card and says why when staging fails', async () => {
      api.stageChecklistDecision.mockRejectedValue(new Error('API PUT /x failed (409)'));
      await openWindow([reply(), archive()]);

      await choose('Yes');
      await click(button('Stage answer'));

      expect(shownTitles()).toEqual(['Reply to Dana']);
      expect(q('.checklist-window__message').textContent).toContain('Basil changed this while you were answering');
    });

    it('offers to send what is staged once nothing is left to answer, and submits any completed so far', async () => {
      api.submitChecklistDecisions.mockResolvedValue({ messages: [{ text: 'staged ones', item_ids: ['reply'] }], skipped: [] });
      await openWindow([reply({ decision: decision() }), archive()]);

      await click(button('Skip for now'));
      expect(q('.decisions__done').textContent).toContain('Nothing is waiting for an answer');
      await click(button('Submit staged answer'));

      expect(api.submitChecklistDecisions).toHaveBeenCalledWith('root-1', ['reply']);
      expect(deliver).toHaveBeenCalledWith('staged ones', ['reply']);
    });

    it('shows what would be sent, as a collapsed list, once the last open decision is staged, and goes back to a card to change it', async () => {
      api.stageChecklistDecision.mockResolvedValue({ item: reply({ decision: decision() }) });
      const staged = archive({ decision: decision({ answer: { selected: [], text: 'Yes, archive it' } }) });
      await openWindow([reply(), staged]);
      api.getChecklist.mockResolvedValue(withDecisions([reply({ decision: decision() }), staged]));

      await choose('Yes');
      await click(button('Stage answer'));

      expect(q('.decisions-review')).not.toBeNull();
      expect(shownTitles()).toEqual([]);
      expect(q('.decisions-navigator__position')).toBeNull();
      expect(q('.decisions-review__heading').textContent).toContain('All 2 answers are staged');
      expect(qa('.decisions-review__title').map(node => node.textContent)).toEqual(['Reply to Dana', 'Archive newsletter']);
      expect(qa('.decisions-review__answer').map(node => node.textContent)).toEqual(['Yes', 'Yes, archive it']);
      expect(q('.decision-submit-bar').textContent).toContain('2 staged');

      await click(button('Change the answer to Archive newsletter'));
      expect(shownTitles()).toEqual(['Archive newsletter']);
      expect(q('.decisions-review')).toBeNull();
      await click(button('Back to the staged answers'));
      expect(q('.decisions-review')).not.toBeNull();
      expect(button('Back to the staged answers')).toBeUndefined();
    });

    it('opens a decision from the list of staged answers by clicking anywhere on its row, but not at the end of a text selection', async () => {
      await openWindow([reply({ decision: decision() }), archive({ decision: decision({ answer: { selected: [], text: 'Yes, archive it' } }) })]);

      const row = qa('.decisions-review__row')[1];
      const selection = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'archive' } as Selection);
      await click(row.querySelector('.decisions-review__answer')!);
      expect(q('.decisions-review')).not.toBeNull();
      selection.mockRestore();

      await click(row.querySelector('.decisions-review__answer')!);
      expect(shownTitles()).toEqual(['Archive newsletter']);
      expect(q('.decisions-review')).toBeNull();
    });

    it('moves focus to the list of staged answers after the last one is staged, and sends them all with Command-Return', async () => {
      api.stageChecklistDecision.mockResolvedValue({ item: reply({ decision: decision() }) });
      api.submitChecklistDecisions.mockResolvedValue({ messages: [{ text: 'both answers', item_ids: ['reply', 'archive'] }], skipped: [] });
      const staged = archive({ decision: decision() });
      await openWindow([reply(), staged]);
      api.getChecklist.mockResolvedValue(withDecisions([reply({ decision: decision() }), staged]));
      const press = async (target: Element, init: KeyboardEventInit) => {
        await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })); });
      };

      await choose('Yes');
      await press(qa('.decision-card')[0], { metaKey: true });

      expect(q('.decisions-review')).not.toBeNull();
      expect(document.activeElement).toBe(q('.decisions-review'));
      expect(q('.decisions-review__hint').textContent).toContain('Command-Return');

      await press(q('.decisions-review'), {});
      expect(api.submitChecklistDecisions).not.toHaveBeenCalled();
      await press(q('.decisions-review'), { metaKey: true });
      expect(api.submitChecklistDecisions).toHaveBeenCalledWith('root-1', ['reply', 'archive']);
      expect(deliver).toHaveBeenCalledWith('both answers', ['reply', 'archive']);
    });

    it('offers no Command-Return send on the list of staged answers when nothing can receive decisions', async () => {
      await openWindow([reply({ decision: decision() }), archive({ decision: decision() })], { deliver: null });

      expect(q('.decisions-review')).not.toBeNull();
      expect(q('.decisions-review__hint')).toBeNull();
    });

    it('shows the list of staged answers at once when everything open was already staged', async () => {
      await openWindow([reply({ decision: decision() }), archive({ decision: decision() })]);

      expect(q('.decisions-review')).not.toBeNull();
      expect(shownTitles()).toEqual([]);
    });

    it('keeps the card, and no list of staged answers, while a skipped decision still has no answer', async () => {
      await openWindow([reply({ decision: decision() }), archive()]);
      await click(button('Skip for now'));

      expect(q('.decisions-review')).toBeNull();
      expect(shownTitles()).toEqual(['Archive newsletter']);
    });

    it('says nothing is waiting when nothing is open, and keeps the sent answers under Handled', async () => {
      await openWindow([reply({ decision: decision({ state: 'submitted' }) })]);
      await click(q('#checklist-tab-decisions'));

      expect(q('.decisions__done').textContent).toContain('Nothing is waiting for an answer now');
      expect(q('.decision-card')).toBeNull();
      await openHandled();
      expect(q('.decision-card').textContent).toContain('You sent: Yes');
    });

    it('remembers the layout and puts it in the request as well as the window', async () => {
      api.getChecklist.mockResolvedValue(withDecisions([reply(), archive()]));
      await render(<DecisionsDock rootTaskId="root-1" deliverDecisions={deliver} />);

      expect(shownTitles()).toEqual(['Reply to Dana']);
      expect(window.localStorage.getItem('basil.checklist.decisionsLayout')).toBe('single');
    });
  });

  it('puts the decisions badge on its own line below the done count', async () => {
    api.getChecklist.mockResolvedValue(withDecisions([reply(), archive()]));
    await render(<ChecklistRailPill rootTaskId="root-1" />);

    const pill = q('.agent-run-rail-checklist-pill');
    expect(Array.from(pill.children).map(node => node.className.split(' ').find(name => name.startsWith('agent-run-rail-checklist-pill__')))).toEqual([
      'agent-run-rail-checklist-pill__count',
      'agent-run-rail-checklist-pill__decisions-region',
    ]);
    expect(pill.querySelector(':scope > .agent-run-rail-checklist-pill__decisions-region .agent-run-rail-checklist-pill__decisions')).not.toBeNull();
    expect(pill.querySelector('.agent-run-rail-checklist-pill__count')!.textContent).toBe('0/2');
  });

  it('tags an open decision in the Items list and badges the rail pill with the count', async () => {
    api.getChecklist.mockResolvedValue(withDecisions([reply(), archive()]));
    await render(<><ChecklistRailPill rootTaskId="root-1" /><ChecklistWindow rootTaskId="root-1" deliverDecisions={deliver} /></>);

    const pill = q<HTMLButtonElement>('.agent-run-rail-checklist-pill');
    expect(pill.querySelector('.agent-run-rail-checklist-pill__decisions')!.textContent).toBe('2');
    expect(pill.getAttribute('aria-label')).toContain('2 decisions to make');
    expect(pill.classList.contains('is-attention')).toBe(true);

    await act(async () => { openChecklistWindow('root-1'); });
    await click(q('#checklist-tab-items'));
    expect(qa('.checklist-row__tag--decision')).toHaveLength(2);
  });

  describe('closing the window after a send', () => {
    const windowOpen = () => q('.checklist-window') !== null;

    it('closes once everything staged was sent and no decision is left to answer', async () => {
      await openWindow([reply({ decision: decision() })]);
      api.getChecklist.mockResolvedValue(withDecisions([reply({ decision: decision({ state: 'submitted' }), updated_at: '2026-11-03 11:00:00' })]));
      api.submitChecklistDecisions.mockResolvedValue({ messages: [{ text: 'sent', item_ids: ['reply'] }], skipped: [] });
      expect(windowOpen()).toBe(true);

      await click(button('Submit staged answer', q('.decision-submit-bar')));

      expect(deliver).toHaveBeenCalledWith('sent', ['reply']);
      expect(windowOpen()).toBe(false);
    });

    it('stays open when a decision is still waiting for an answer after the send', async () => {
      await openWindow([reply({ decision: decision() }), archive()]);
      api.getChecklist.mockResolvedValue(withDecisions([reply({ decision: decision({ state: 'submitted' }), updated_at: '2026-11-03 11:00:00' }), archive()]));
      api.submitChecklistDecisions.mockResolvedValue({ messages: [{ text: 'sent', item_ids: ['reply'] }], skipped: [] });

      await click(button('Submit staged answer', q('.decision-submit-bar')));

      expect(deliver).toHaveBeenCalledWith('sent', ['reply']);
      expect(windowOpen()).toBe(true);
      expect(qa('.decision-card__title').map(node => node.textContent)).toEqual(['Archive newsletter']);
    });

    it('stays open and says why when Basil could not take the message', async () => {
      await openWindow([reply({ decision: decision() })]);
      deliver.mockRejectedValue(new Error('offline'));
      api.revertChecklistDecisions.mockResolvedValue({ reverted: ['reply'], skipped: [] });
      api.submitChecklistDecisions.mockResolvedValue({ messages: [{ text: 'sent', item_ids: ['reply'] }], skipped: [] });

      await click(button('Submit staged answer', q('.decision-submit-bar')));

      expect(windowOpen()).toBe(true);
      expect(q('.checklist-window__message').textContent).toContain('Basil could not take 1 decision');
    });

    it('stays open when the server left a decision out of the send', async () => {
      await openWindow([reply({ decision: decision() })]);
      api.getChecklist.mockResolvedValue(withDecisions([reply({ decision: decision() })]));
      api.submitChecklistDecisions.mockResolvedValue({ messages: [], skipped: [{ item_id: 'reply', reason: 'over_budget' }] });

      await click(button('Submit staged answer', q('.decision-submit-bar')));

      expect(windowOpen()).toBe(true);
    });

    it('does not close on its own when the last decision is dismissed rather than sent', async () => {
      api.updateChecklistItem.mockResolvedValue({ item: reply({ status: 'dropped', revision: 2 }), changed: true });
      await openWindow([reply()]);
      api.getChecklist.mockResolvedValue(withDecisions([reply({ status: 'dropped', revision: 2 })]));

      await click(button('Dismiss', card('Reply to Dana')));

      expect(windowOpen()).toBe(true);
    });
  });
});
