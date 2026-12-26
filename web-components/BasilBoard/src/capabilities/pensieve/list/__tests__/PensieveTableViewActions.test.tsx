import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import PensieveListHost from '../PensieveListHost';
import PensieveTableView from '../PensieveTableView';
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
vi.mock('../../GraphEntityReplyPanel', () => ({ default: () => null }));
vi.mock('../../constellation/ConstellationNodeRemoval', () => ({ default: () => null }));

function renderTable() {
  const onOpenNode = vi.fn();
  const onFocusEntity = vi.fn();
  const nodes = hostNodes();
  const result = makeResult(nodes);
  render(
    <PensieveListHost
      enabled
      result={result}
      nodes={nodes}
      navigation={{}}
      resetKey="table"
      onFocusEntity={onFocusEntity}
      onGraphChanged={vi.fn()}
    >
      <PensieveTableView
        nodes={nodes}
        attributeDefinitions={[]}
        specColumns={null}
        onOpenNode={onOpenNode}
        expandedLinksByKey={{}}
        onToggleLinksExpanded={vi.fn()}
        onSelectLink={vi.fn()}
      />
    </PensieveListHost>,
  );
  return { onOpenNode, onFocusEntity };
}

function rowOf(title: string): HTMLElement {
  return screen.getByRole('button', { name: title }).closest('tr') as HTMLElement;
}

describe('PensieveTableView inside the list host', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('adds an actions column and shows each type with its shape and color', () => {
    renderTable();
    expect(screen.getByRole('columnheader', { name: 'Actions' })).toBeTruthy();
    const budgetRow = rowOf('Approve the budget');
    expect(budgetRow.querySelector('.pensieve-type-cell .constellation-legend__shape--step')).toBeTruthy();
    expect(within(budgetRow).getByText('Needs you')).toBeTruthy();
    expect(within(budgetRow).getByRole('img', { name: 'Open decision for you' })).toBeTruthy();
  });

  it('selects a row and opens the inspector when its title is clicked', () => {
    const { onOpenNode } = renderTable();
    fireEvent.click(screen.getByRole('button', { name: 'Approve the budget' }));
    expect(screen.getByRole('button', { name: 'Add link' })).toBeTruthy();
    expect(rowOf('Approve the budget').getAttribute('aria-current')).toBe('true');
    expect(rowOf('Approve the budget').className).toContain('is-selected');
    expect(onOpenNode).not.toHaveBeenCalled();
  });

  it('opens the action menu from a right-click and from the Actions button', () => {
    renderTable();
    fireEvent.contextMenu(rowOf('Waiting task'));
    expect(screen.getByRole('dialog', { name: 'Actions for Waiting task' })).toBeTruthy();
    fireEvent.mouseDown(document.body);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Old to-do' }));
    expect(screen.getByRole('dialog', { name: 'Actions for Old to-do' })).toBeTruthy();
  });

  it('opens the record from the icon button and fades a finished row', () => {
    const { onOpenNode } = renderTable();
    fireEvent.click(screen.getByRole('button', { name: 'Open Plan the launch in a separate window' }));
    expect(onOpenNode.mock.calls[0][0].id).toBe('plan');
    expect(rowOf('Old to-do').className).toContain('is-finished');
  });
});
