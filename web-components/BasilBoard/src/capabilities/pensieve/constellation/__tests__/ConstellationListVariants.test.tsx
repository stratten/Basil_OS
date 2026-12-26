import type { ComponentProps } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ConstellationInspector from '../ConstellationInspector';
import ConstellationLegend from '../ConstellationLegend';
import ConstellationNodeActionMenu from '../ConstellationNodeActionMenu';
import ConstellationTriagePanel from '../ConstellationTriagePanel';
import type { ConstellationEdge, ConstellationNode } from '../constellationTypes';

vi.mock('../../entityDetailsApi', () => ({ fetchEntityDetails: vi.fn(async () => null) }));
vi.mock('../../GraphEntityReplyPanel', () => ({ default: () => null }));
vi.mock('../ConstellationNodeRemoval', () => ({ default: () => <button type="button">Delete</button> }));

function makeItem(overrides: Partial<ConstellationNode> = {}): ConstellationNode {
  return {
    id: 'item-1',
    entityType: 'checklist_item',
    displayName: 'Send the agenda',
    sourceRecordId: 'rec-1',
    ownerSessionId: 'root-1',
    canonicalKey: null,
    workState: 'open',
    waitingOnUser: false,
    priorityNum: null,
    severityNum: null,
    effortNum: null,
    dueAt: null,
    lastSyncedAt: null,
    openUrl: null,
    summary: '',
    degree: 1,
    ring: 3,
    radius: 14,
    tone: 'active',
    form: 'orb',
    isFinished: false,
    x: 0,
    y: 0,
    x3d: 0,
    y3d: 0,
    z3d: 0,
    isFocal: false,
    isVirtualHub: false,
    attributes: {},
    ...overrides,
  } as ConstellationNode;
}

const NEIGHBOR = makeItem({ id: 'item-2', displayName: 'Book the room' });
const EDGE: ConstellationEdge = { id: 'e1', fromId: 'item-1', toId: 'item-2', edgeType: 'relates_to', state: 'active', reason: '' };

function renderInspector(extra: Partial<ComponentProps<typeof ConstellationInspector>> = {}) {
  const node = makeItem();
  return render(
    <ConstellationInspector
      node={node}
      connectedEdges={[EDGE]}
      nodeById={new Map([[node.id, node], [NEIGHBOR.id, NEIGHBOR]])}
      navigation={{}}
      onClose={vi.fn()}
      onFocusHere={vi.fn()}
      onSelectNeighbor={vi.fn()}
      onGraphChanged={vi.fn()}
      {...extra}
    />,
  );
}

describe('ConstellationInspector without a connect mode', () => {
  it('leaves out Connect on map and keeps every other action', () => {
    renderInspector({ linksLabel: 'Linked items' });
    expect(screen.queryByRole('button', { name: 'Connect on map' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel connect' })).toBeNull();
    // Merge is offered only for mergeable types, so a checklist item does not show it.
    for (const name of ['Focus here', 'Reply or follow up', 'Add link', 'Attributes']) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
    // The stubbed removal controls say Delete: one for the item itself and one on the linked checklist item's row.
    expect(screen.getAllByRole('button', { name: 'Delete' }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Linked items (1)')).toBeTruthy();
  });

  it('still shows Connect on map and the map\'s heading when the map passes its connect props', () => {
    const onToggleConnectMode = vi.fn();
    renderInspector({ isConnecting: false, onToggleConnectMode });
    fireEvent.click(screen.getByRole('button', { name: 'Connect on map' }));
    expect(onToggleConnectMode).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Connected in map (1)')).toBeTruthy();
  });
});

describe('ConstellationNodeActionMenu without a connect mode', () => {
  const renderMenu = (extra: Partial<ComponentProps<typeof ConstellationNodeActionMenu>> = {}) =>
    render(
      <ConstellationNodeActionMenu
        node={makeItem()}
        anchor={{ x: 10, y: 10 }}
        viewportSize={{ width: 800, height: 600 }}
        navigation={{}}
        onInspect={vi.fn()}
        onFocusHere={vi.fn()}
        onRemoved={vi.fn()}
        onClose={vi.fn()}
        {...extra}
      />,
    );

  it('offers Inspect and Focus here but not Connect on map', () => {
    renderMenu();
    expect(screen.getByRole('button', { name: 'Inspect' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Focus here' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect on map' })).toBeNull();
  });

  it('still offers Connect on map when the map passes it', () => {
    const onToggleConnect = vi.fn();
    renderMenu({ isConnecting: false, onToggleConnect });
    fireEvent.click(screen.getByRole('button', { name: 'Connect on map' }));
    expect(onToggleConnect).toHaveBeenCalledTimes(1);
  });
});

describe('ConstellationTriagePanel variants', () => {
  const items = [{ id: 'x', displayName: 'Item X', entityType: 'todo' }];
  const base = { items, scope: 'all' as const, index: 0, onPrevious: vi.fn(), onNext: vi.fn(), onEnd: vi.fn(), draftCount: 0, sendingDrafts: false, onSendDrafts: vi.fn() };

  it('floats over the map by default', () => {
    render(<ConstellationTriagePanel {...base} />);
    expect(screen.getByRole('region', { name: 'Triage waiting items' }).className).not.toContain('constellation-triage--dock');
  });

  it('docks in the page flow when asked', () => {
    render(<ConstellationTriagePanel {...base} variant="dock" />);
    expect(screen.getByRole('region', { name: 'Triage waiting items' }).className).toContain('constellation-triage--dock');
  });
});

describe('ConstellationLegend variants', () => {
  it('is the map key by default', () => {
    render(<ConstellationLegend nodes={[{ entityType: 'agent_task' }]} />);
    expect(screen.getByLabelText('Map key').className).not.toContain('constellation-legend--docked');
  });

  it('is an item key in the page flow when docked', () => {
    render(<ConstellationLegend docked nodes={[{ entityType: 'agent_task' }]} />);
    expect(screen.getByLabelText('Item key').className).toContain('constellation-legend--docked');
    expect(screen.getByText('Needs you')).toBeTruthy();
  });
});
