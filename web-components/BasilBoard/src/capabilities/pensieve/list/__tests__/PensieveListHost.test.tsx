import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { GraphViewResult } from '../../pensieveApi';
import { resetReplyDrafts, setReplyDraft } from '../../replyDrafts';
import { entityTypeKeySet } from '../ItemMarks';
import PensieveCardsView from '../PensieveCardsView';
import PensieveListHost from '../PensieveListHost';
import { hostNodes, makeResult } from './listFixtures';

vi.mock('../../../../services/bridge', () => ({
  openExistingAgentTaskWidget: vi.fn(),
  openDetachedAgentTaskWindow: vi.fn(),
  openMeetingWorkspace: vi.fn(),
  openConversationThreadWindow: vi.fn(),
  openExternalUrl: vi.fn(),
  enqueueAgentTaskOriginNavigation: vi.fn(),
}));
vi.mock('../../entityDetailsApi', () => ({ fetchEntityDetails: vi.fn(async () => null) }));
vi.mock('../../GraphEntityReplyPanel', () => ({
  default: ({ entityId }: { entityId: string }) => <div data-testid="reply-panel">{entityId}</div>,
}));
const undo = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../constellation/ConstellationNodeRemoval', () => ({
  default: ({ node, onRemoved }: { node: unknown; onRemoved: (node: unknown, message: string, undo?: () => Promise<void>) => void }) => (
    <>
      <button type="button" onClick={() => onRemoved(node, 'Archived the task.')}>Archive item</button>
      <button type="button" onClick={() => onRemoved(node, 'Removed the topic.', undo)}>Remove item</button>
    </>
  ),
}));
vi.mock('../../ReplyDraftsReviewDialog', () => ({
  default: () => <div role="dialog" aria-label="Review drafts" />,
}));

function renderHost(enabled = true, resultOverrides: Partial<GraphViewResult> = {}) {
  const onFocusEntity = vi.fn();
  const onGraphChanged = vi.fn();
  const onOpenNode = vi.fn();
  const allNodes = hostNodes();
  const ui = (resetKey: string, shown = allNodes) => {
    const result = makeResult(shown, resultOverrides);
    return (
      <PensieveListHost
        enabled={enabled}
        result={result}
        nodes={shown}
        navigation={{}}
        resetKey={resetKey}
        onFocusEntity={onFocusEntity}
        onGraphChanged={onGraphChanged}
      >
        <PensieveCardsView
          groups={result.groups}
          nodeById={new Map(shown.map((node) => [node.id, node]))}
          entityTypeKeys={entityTypeKeySet(result.type_definitions)}
          onOpenNode={onOpenNode}
          expandedLinksByKey={{}}
          onToggleLinksExpanded={vi.fn()}
          onSelectLink={vi.fn()}
        />
      </PensieveListHost>
    );
  };
  const utils = render(ui('view-1'));
  return {
    ...utils,
    onFocusEntity,
    onGraphChanged,
    onOpenNode,
    changeResetKey: (key: string) => utils.rerender(ui(key)),
    showOnly: (ids: string[]) => utils.rerender(ui('view-1', allNodes.filter((node) => ids.includes(node.id)))),
  };
}

function rowOf(title: string): HTMLElement {
  return screen.getByRole('button', { name: title }).closest('li') as HTMLElement;
}

describe('PensieveListHost with the grouped cards', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    resetReplyDrafts();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetReplyDrafts();
  });

  it('opens the inspector when a row title is clicked and does not open the record', () => {
    const { onOpenNode } = renderHost();
    expect(screen.queryByRole('button', { name: 'Add link' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Approve the budget' }));
    expect(screen.getByRole('button', { name: 'Add link' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reply or follow up' })).toBeTruthy();
    expect(screen.getByText('Linked items (1)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect on map' })).toBeNull();
    expect(rowOf('Approve the budget').getAttribute('aria-current')).toBe('true');
    expect(rowOf('Approve the budget').className).toContain('is-selected');
    expect(screen.getByLabelText('Inspector for Approve the budget').className).toContain('is-expanded');
    expect(onOpenNode).not.toHaveBeenCalled();
  });

  it('collapses the inspector when the selected item leaves the view', () => {
    const { showOnly } = renderHost();
    fireEvent.click(screen.getByRole('button', { name: 'Approve the budget' }));
    expect(screen.getByLabelText('Inspector for Approve the budget').className).toContain('is-expanded');
    showOnly(['plan', 'waiting']);
    expect(screen.queryByRole('button', { name: 'Approve the budget' })).toBeNull();
    expect(screen.getByLabelText('Inspector for Approve the budget').className).toContain('is-collapsed');
  });

  it('opens the item\'s record only from the icon button on the row', () => {
    const { onOpenNode } = renderHost();
    fireEvent.click(screen.getByRole('button', { name: 'Open Approve the budget in a separate window' }));
    expect(onOpenNode).toHaveBeenCalledTimes(1);
    expect(onOpenNode.mock.calls[0][0].id).toBe('budget');
    expect(screen.queryByRole('button', { name: 'Add link' })).toBeNull();
  });

  it('opens the map\'s action menu on right-click, without a connect action, and Focus here sets the focus filter', () => {
    const { onFocusEntity } = renderHost();
    fireEvent.contextMenu(rowOf('Approve the budget'));
    const menu = screen.getByRole('dialog', { name: 'Actions for Approve the budget' });
    expect(within(menu).getByRole('button', { name: 'Inspect' })).toBeTruthy();
    expect(within(menu).queryByRole('button', { name: 'Connect on map' })).toBeNull();
    expect(within(menu).getByTestId('reply-panel').textContent).toBe('budget');
    fireEvent.click(within(menu).getByRole('button', { name: 'Focus here' }));
    expect(onFocusEntity).toHaveBeenCalledWith({ id: 'budget', displayName: 'Approve the budget', entityType: 'checklist_item' });
    expect(screen.queryByRole('dialog', { name: 'Actions for Approve the budget' })).toBeNull();
  });

  it('opens the same menu from the Actions button and from the context-menu key, and closes it on an outside press', () => {
    renderHost();
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Plan the launch' }));
    expect(screen.getByRole('dialog', { name: 'Actions for Plan the launch' })).toBeTruthy();
    expect(rowOf('Plan the launch').className).toContain('is-menu-open');
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog', { name: 'Actions for Plan the launch' })).toBeNull();
    fireEvent.keyDown(rowOf('Waiting task'), { key: 'ContextMenu' });
    expect(screen.getByRole('dialog', { name: 'Actions for Waiting task' })).toBeTruthy();
    fireEvent.mouseDown(document.body);
    fireEvent.keyDown(rowOf('Old to-do'), { key: 'F10', shiftKey: true });
    expect(screen.getByRole('dialog', { name: 'Actions for Old to-do' })).toBeTruthy();
  });

  it('opens the inspector from the menu\'s Inspect action', () => {
    renderHost();
    fireEvent.contextMenu(rowOf('Plan the launch'));
    fireEvent.click(screen.getByRole('button', { name: 'Inspect' }));
    expect(screen.getByRole('button', { name: 'Add link' })).toBeTruthy();
    expect(rowOf('Plan the launch').getAttribute('aria-current')).toBe('true');
  });

  it('gives each row the map\'s marks and tags', () => {
    renderHost();
    const budget = within(rowOf('Approve the budget'));
    expect(budget.getByRole('img', { name: 'Open decision for you' })).toBeTruthy();
    expect(budget.getByText('Needs you')).toBeTruthy();
    const plan = within(rowOf('Plan the launch'));
    expect(plan.getByRole('img', { name: 'Running now' })).toBeTruthy();
    expect(plan.getByText('Running')).toBeTruthy();
    const waiting = within(rowOf('Waiting task'));
    expect(waiting.getByRole('img', { name: /Task waiting on you/ })).toBeTruthy();
    expect(waiting.getByText('Task waiting on you')).toBeTruthy();
    expect(rowOf('Old to-do').className).toContain('is-finished');
  });

  it('shows the key above the list in the page flow', () => {
    renderHost();
    const key = screen.getByLabelText('Item key');
    expect(key.className).toContain('constellation-legend--docked');
    expect(within(key).getByText('Needs you')).toBeTruthy();
    expect(within(key).getByText('Task waiting on you')).toBeTruthy();
  });

  it('steps through triage in a docked panel and marks the row it is on', () => {
    renderHost();
    expect(screen.queryByRole('button', { name: 'Triage all (2)' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Triage decisions (2)' }));
    const panel = screen.getByRole('region', { name: 'Triage waiting items' });
    expect(panel.className).toContain('constellation-triage--dock');
    expect(within(panel).getByText('Open decisions: 1 of 2')).toBeTruthy();
    expect(within(panel).getByTestId('reply-panel').textContent).toBe('budget');
    expect(rowOf('Approve the budget').className).toContain('is-triage-current');
    expect(screen.queryByRole('button', { name: 'Add link' })).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: 'Next' }));
    expect(within(panel).getByText('Open decisions: 2 of 2')).toBeTruthy();
    expect(rowOf('Waiting task').className).toContain('is-triage-current');
    expect(rowOf('Approve the budget').className).not.toContain('is-triage-current');
    fireEvent.click(screen.getByRole('button', { name: 'End triage' }));
    expect(screen.queryByRole('region', { name: 'Triage waiting items' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Triage decisions (2)' })).toBeTruthy();
  });

  it('counts drafts from the shared store and opens the review before anything is sent', () => {
    renderHost();
    expect(screen.queryByRole('button', { name: /Send drafts/ })).toBeNull();
    act(() => {
      setReplyDraft('budget', { text: 'Yes, approve it', selected: null, staged: false });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send drafts (1)' }));
    expect(screen.getByRole('dialog', { name: 'Review drafts' })).toBeTruthy();
  });

  it('closes the inspector, says what happened and reloads the view after an item is archived', () => {
    const { onGraphChanged } = renderHost();
    fireEvent.click(screen.getByRole('button', { name: 'Plan the launch' }));
    expect(screen.getByRole('button', { name: 'Add link' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Archive item' }));
    expect(screen.getByText('Archived the task.').closest('.constellation-banner')).toBeTruthy();
    expect(onGraphChanged).toHaveBeenCalledTimes(1);
    expect(rowOf('Plan the launch').getAttribute('aria-current')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Archived the task.')).toBeNull();
  });

  it('offers Undo on the notice for a removal that can be taken back, runs it, and reloads the view', async () => {
    undo.mockClear();
    const { onGraphChanged } = renderHost();
    fireEvent.click(screen.getByRole('button', { name: 'Plan the launch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove item' }));
    expect(screen.getByText('Removed the topic.').closest('.constellation-banner')).toBeTruthy();
    expect(onGraphChanged).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Undo' })); });
    expect(undo).toHaveBeenCalledTimes(1);
    expect(onGraphChanged).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Removed the topic.')).toBeNull();
  });

  it('says why when the Undo fails, and offers no Undo after an archive', async () => {
    undo.mockClear();
    undo.mockRejectedValueOnce(new Error('Could not restore this item.'));
    renderHost();
    fireEvent.click(screen.getByRole('button', { name: 'Plan the launch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Archive item' }));
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    fireEvent.click(screen.getByRole('button', { name: 'Plan the launch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove item' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Undo' })); });
    expect(screen.getByText('Could not restore this item.')).toBeTruthy();
  });

  it('drops the selection and the menu when the view or layout changes', () => {
    const { changeResetKey } = renderHost();
    fireEvent.click(screen.getByRole('button', { name: 'Approve the budget' }));
    fireEvent.contextMenu(rowOf('Waiting task'));
    expect(screen.getByRole('dialog', { name: 'Actions for Waiting task' })).toBeTruthy();
    changeResetKey('view-2');
    expect(screen.queryByRole('button', { name: 'Add link' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Actions for Waiting task' })).toBeNull();
    expect(rowOf('Approve the budget').getAttribute('aria-current')).toBeNull();
  });

  it('colors and dims rows by the view\'s highlight rules and lists the matched rule in the key', () => {
    renderHost(true, {
      spec: {
        title: 'All Open Work',
        layout: 'grouped_cards',
        entity_types: ['agent_task', 'checklist_item', 'todo'],
        group_by_mode: 'work_state',
        render_rules: [
          { id: 'budget-rule', label: 'Needs a yes or no', when: { entity_ids: ['budget'] }, style: { color: 'danger', glow: 'soft', opacity: 0.8 } },
        ],
      },
    });
    const budgetRow = rowOf('Approve the budget');
    const dot = within(budgetRow).getByRole('img', { name: 'Needs a yes or no' });
    expect(dot.className).toContain('constellation-legend__dot--rule-danger');
    expect(budgetRow.style.opacity).toBe('0.8');
    expect(within(screen.getByLabelText('Item key')).getByText('Needs a yes or no')).toBeTruthy();
    expect(within(rowOf('Plan the launch')).queryByRole('img', { name: 'Needs a yes or no' })).toBeNull();
    expect(rowOf('Plan the launch').style.opacity).toBe('');
  });

  it('renders the children untouched when disabled, as for the map, and rows fall back to opening the record', () => {
    const { onOpenNode } = renderHost(false);
    expect(screen.queryByLabelText('Item key')).toBeNull();
    expect(screen.queryByRole('button', { name: /Triage/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Approve the budget' }));
    expect(onOpenNode).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Add link' })).toBeNull();
  });
});
