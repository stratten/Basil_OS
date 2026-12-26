import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ConstellationInspector from '../ConstellationInspector';
import ConstellationView from '../ConstellationView';
import type { ConstellationEdge, ConstellationNode } from '../constellationScene';
import type { GraphViewResult } from '../../pensieveApi';
import { fetchEntityDetails, type EntityDetails } from '../../entityDetailsApi';

vi.mock('../../entityDetailsApi', () => ({ fetchEntityDetails: vi.fn().mockResolvedValue(null) }));

function makeNode(summary: string, overrides: Partial<ConstellationNode> = {}): ConstellationNode {
  return {
    id: 'todo-1',
    entityType: 'todo',
    displayName: 'Document cleanup',
    sourceRecordId: 'todo-rec-1',
    ownerSessionId: null,
    canonicalKey: null,
    workState: 'open',
    waitingOnUser: false,
    priorityNum: 2,
    severityNum: null,
    effortNum: 3,
    dueAt: null,
    lastSyncedAt: null,
    openUrl: null,
    summary,
    degree: 1,
    ring: 2,
    radius: 15,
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
  };
}

describe('ConstellationInspector rich summary rendering', () => {
  it('renders sanitized HTML lists instead of raw markup tags', () => {
    const htmlSummary =
      '<ul><li>Investigate document cleanup tools - e.g. cropping.&nbsp;</li><li>Deduplicate fields between top section and Document fields.&nbsp;</li><li>Show status of processing in UI.&nbsp;</li></ul><script>alert(1)</script>';
    const node = makeNode(htmlSummary);

    const { container } = render(
      <ConstellationInspector
        node={node}
        connectedEdges={[]}
        nodeById={new Map([[node.id, node]])}
        isConnecting={false}
        navigation={{}}
        onClose={vi.fn()}
        onFocusHere={vi.fn()}
        onToggleConnectMode={vi.fn()}
        onSelectNeighbor={vi.fn()}
        onGraphChanged={vi.fn()}
      />,
    );

    const items = container.querySelectorAll('.constellation-inspector__summary li');
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain('Investigate document cleanup tools');
    expect(container.querySelector('.constellation-inspector__summary')?.textContent).not.toContain('<ul>');
    expect(container.querySelector('script')).toBeNull();
  });

  it('renders Markdown formatting cleanly for non-HTML summaries', () => {
    const node = makeNode('**Next step:** review `constellationScene.ts`\n\n- Confirm links');

    const { container } = render(
      <ConstellationInspector
        node={node}
        connectedEdges={[]}
        nodeById={new Map([[node.id, node]])}
        isConnecting={false}
        navigation={{}}
        onClose={vi.fn()}
        onFocusHere={vi.fn()}
        onToggleConnectMode={vi.fn()}
        onSelectNeighbor={vi.fn()}
        onGraphChanged={vi.fn()}
      />,
    );

    expect(screen.getByText('Next step:').tagName).toBe('STRONG');
    expect(container.querySelector('.constellation-inspector__summary code')?.textContent).toBe('constellationScene.ts');
    expect(container.querySelectorAll('.constellation-inspector__summary li')).toHaveLength(1);
  });

  it('places open-in-window and circular close buttons in the header and supports opening connected items without shifting map focus', () => {
    const node = makeNode('Primary task summary', {
      id: 'task-1',
      entityType: 'agent_task',
      displayName: 'Weekly Status Consolidation',
      sourceRecordId: 'task-rec-1',
    });
    const neighbor = makeNode('Meeting summary', {
      id: 'meeting-1',
      entityType: 'meeting',
      displayName: 'CrownCare Kickoff',
      sourceRecordId: 'session-42',
    });
    const edge: ConstellationEdge = {
      id: 'edge-1',
      fromId: node.id,
      toId: neighbor.id,
      edgeType: 'discussed_in',
      state: 'active',
      reason: 'linked from meeting',
    };
    const openTask = vi.fn();
    const openMeeting = vi.fn();
    const onSelectNeighbor = vi.fn();
    const onClose = vi.fn();

    render(
      <ConstellationInspector
        node={node}
        connectedEdges={[edge]}
        nodeById={new Map([
          [node.id, node],
          [neighbor.id, neighbor],
        ])}
        isConnecting={false}
        navigation={{ openTask, openMeeting }}
        onClose={onClose}
        onFocusHere={vi.fn()}
        onToggleConnectMode={vi.fn()}
        onSelectNeighbor={onSelectNeighbor}
        onGraphChanged={vi.fn()}
      />,
    );

    expect(screen.queryByText('Actions')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Open Weekly Status Consolidation in a separate window' }));
    expect(openTask).toHaveBeenCalledWith('task-rec-1');

    fireEvent.click(screen.getByRole('button', { name: 'Open CrownCare Kickoff in a separate window' }));
    expect(openMeeting).toHaveBeenCalledWith('session-42');
    expect(onSelectNeighbor).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('CrownCare Kickoff'));
    expect(onSelectNeighbor).toHaveBeenCalledWith(neighbor);

    fireEvent.click(screen.getByRole('button', { name: 'Close inspector' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows Sent · awaiting agent badge instead of Needs your input when pendingAgentAction is true', () => {
    const submittedNode: ConstellationNode = {
      ...makeNode('Waiting on agent clearance'),
      entityType: 'checklist_item',
      workState: 'waiting_user',
      waitingOnUser: true,
      pendingAgentAction: true,
    };

    render(
      <ConstellationInspector
        node={submittedNode}
        connectedEdges={[]}
        nodeById={new Map([[submittedNode.id, submittedNode]])}
        isConnecting={false}
        navigation={{}}
        onClose={vi.fn()}
        onFocusHere={vi.fn()}
        onToggleConnectMode={vi.fn()}
        onSelectNeighbor={vi.fn()}
        onGraphChanged={vi.fn()}
      />,
    );

    expect(screen.getByText('Sent · awaiting agent')).toBeTruthy();
    expect(screen.queryByText('Needs your input')).toBeNull();
  });

  it('shows each connected item with the same state ring and staged dot it has on the map', () => {
    const hub = makeNode('Hub node');
    const neighbor = (id: string, overrides: Partial<ConstellationNode>): ConstellationNode => ({
      ...makeNode(id, { entityType: 'checklist_item', workState: 'waiting_user', waitingOnUser: true, ...overrides }),
      id,
      displayName: id,
    });
    const neighbors = [
      neighbor('Asks you', { decisionPending: true }),
      neighbor('Staged answer', { decisionPending: true, decisionStaged: true }),
      neighbor('Sent answer', { pendingAgentAction: true }),
      neighbor('Plain waiting', {}),
      { ...neighbor('Running task', { entityType: 'agent_task', waitingOnUser: false, workState: 'in_progress' }) },
    ];
    const edges: ConstellationEdge[] = neighbors.map((n, i) => ({ id: `e-${i}`, fromId: hub.id, toId: n.id, edgeType: 'relates_to', state: 'active', reason: '' }));
    const nodeById = new Map<string, ConstellationNode>([[hub.id, hub], ...neighbors.map((n) => [n.id, n] as const)]);

    const { container } = render(
      <ConstellationInspector
        node={hub}
        connectedEdges={edges}
        nodeById={nodeById}
        isConnecting={false}
        navigation={{}}
        onClose={vi.fn()}
        onFocusHere={vi.fn()}
        onToggleConnectMode={vi.fn()}
        onSelectNeighbor={vi.fn()}
        onGraphChanged={vi.fn()}
      />,
    );

    const row = (name: string) => screen.getByText(name).closest('li') as HTMLElement;
    expect(row('Asks you').querySelector('.constellation-state-swatch--decision')).not.toBeNull();
    // A staged answer turns the amber ring green, and keeps the green dot.
    expect(row('Staged answer').querySelector('.constellation-state-swatch--staged')).not.toBeNull();
    expect(row('Staged answer').querySelector('.constellation-state-swatch--decision')).toBeNull();
    expect(row('Staged answer').querySelector('.constellation-state-swatch__staged')).not.toBeNull();
    expect(row('Asks you').querySelector('.constellation-state-swatch--staged')).toBeNull();
    expect(row('Sent answer').querySelector('.constellation-state-swatch--sent')).not.toBeNull();
    expect(row('Running task').querySelector('.constellation-state-swatch--running')).not.toBeNull();
    expect(row('Plain waiting').querySelector('.constellation-state-swatch')).toBeNull();
    expect(container.querySelectorAll('.constellation-state-swatch').length).toBe(4);
  });

  it('renders all connected map neighbors instead of truncating at 12', () => {
    const hub = makeNode('Hub node');
    const neighbors = Array.from({ length: 16 }, (_, i) => ({
      ...makeNode(`Neighbor ${i + 1}`),
      id: `n-${i + 1}`,
      displayName: `Neighbor ${i + 1}`,
    }));
    const edges: ConstellationEdge[] = neighbors.map((n, i) => ({
      id: `e-${i + 1}`,
      fromId: hub.id,
      toId: n.id,
      edgeType: 'relates_to',
      state: 'active',
      reason: '',
    }));
    const nodeById = new Map<string, ConstellationNode>([[hub.id, hub], ...neighbors.map((n) => [n.id, n] as const)]);

    render(
      <ConstellationInspector
        node={hub}
        connectedEdges={edges}
        nodeById={nodeById}
        isConnecting={false}
        navigation={{}}
        onClose={vi.fn()}
        onFocusHere={vi.fn()}
        onToggleConnectMode={vi.fn()}
        onSelectNeighbor={vi.fn()}
        onGraphChanged={vi.fn()}
      />,
    );

    expect(screen.getByText('Connected in map (16)')).toBeTruthy();
    expect(screen.getByText('Neighbor 1')).toBeTruthy();
    expect(screen.getByText('Neighbor 16')).toBeTruthy();
  });

  it('orders 2D zoom controls minus-then-plus and navigates back and forward through map history', () => {
    const viewResult: GraphViewResult = {
      spec: {
        title: 'All Open Work',
        layout: 'constellation_3d',
        entity_types: ['agent_task', 'checklist_item'],
        group_by_mode: 'work_state',
        include_edges: true,
      },
      nodes: [
        {
          id: 'task-a',
          entity_type: 'agent_task',
          display_name: 'Task Alpha',
          source_record_id: 'root-a',
          summary: '',
          work_state: 'in_progress',
          waiting_on_user: false,
          owner_session_id: 'root-a',
          priority_num: 3,
          severity_num: null,
          effort_num: 5,
          due_at: null,
          degree: 1,
          attributes: {},
          group_keys: ['in_progress'],
          links: [],
        },
      ],
      edges: [],
      groups: [],
      stats: { node_count: 1, edge_count: 0, waiting_on_user_count: 0, group_count: 1 },
      coverage_warnings: [],
    };

    render(<ConstellationView result={viewResult} navigation={{}} onGraphChanged={vi.fn()} />);

    // Verify 2D zoom buttons are ordered Zoom out (−) on the left, Zoom in (+) on the right, with the links toggle beside Reset, and the G chip first.
    const zoomGroup = screen.getByRole('group', { name: 'Map zoom controls' });
    const zoomButtons = Array.from(zoomGroup.querySelectorAll('button')).map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim());
    expect(zoomButtons).toEqual(['G: 1.00', 'Zoom out', 'Zoom in', 'Links', 'View all', 'Reset']);

    // Verify top-left Back/Forward history navigator tracks layout/focus changes.
    const backBtn = screen.getByRole('button', { name: 'Navigate back' }) as HTMLButtonElement;
    const fwdBtn = screen.getByRole('button', { name: 'Navigate forward' }) as HTMLButtonElement;
    expect(backBtn.disabled).toBe(true);
    expect(fwdBtn.disabled).toBe(true);

    const solarBtn = screen.getByRole('button', { name: 'Focus Solar System' });
    const clustersBtn = screen.getByRole('button', { name: 'Global Clusters' });
    expect(clustersBtn.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(solarBtn);
    expect(solarBtn.getAttribute('aria-pressed')).toBe('true');
    expect(backBtn.disabled).toBe(false);
    expect(fwdBtn.disabled).toBe(true);

    fireEvent.click(backBtn);
    expect(clustersBtn.getAttribute('aria-pressed')).toBe('true');
    expect(backBtn.disabled).toBe(true);
    expect(fwdBtn.disabled).toBe(false);

    fireEvent.click(fwdBtn);
    expect(solarBtn.getAttribute('aria-pressed')).toBe('true');
    expect(backBtn.disabled).toBe(false);
    expect(fwdBtn.disabled).toBe(true);
  });
});

describe('ConstellationInspector connected count', () => {
  it('reports hidden links and toggles showing all of them on the map', () => {
    const node = makeNode('Task', { id: 'task-1', entityType: 'agent_task', displayName: 'Delegating Call To-Dos' });
    const neighbor = makeNode('', { id: 'item-1', entityType: 'checklist_item', displayName: 'Waiting item 1' });
    const edge: ConstellationEdge = { id: 'e1', fromId: neighbor.id, toId: node.id, edgeType: 'belongs_to', state: 'active', reason: '' };
    const onToggleExpanded = vi.fn();
    const props = {
      node,
      connectedEdges: [edge],
      nodeById: new Map([[node.id, node], [neighbor.id, neighbor]]),
      isConnecting: false,
      navigation: {},
      onClose: vi.fn(),
      onFocusHere: vi.fn(),
      onToggleConnectMode: vi.fn(),
      onSelectNeighbor: vi.fn(),
      onGraphChanged: vi.fn(),
      onToggleExpanded,
    };

    const { rerender } = render(<ConstellationInspector {...props} linkedCount={22} isExpanded={false} />);
    expect(screen.getByText('Connected in map (1 of 22 shown)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show all on map' }));
    expect(onToggleExpanded).toHaveBeenCalledTimes(1);

    rerender(<ConstellationInspector {...props} linkedCount={1} isExpanded />);
    expect(screen.getByText('Connected in map (1)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show fewer' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('ConstellationInspector removal', () => {
  const baseProps = (node: ConstellationNode) => ({
    node,
    connectedEdges: [],
    nodeById: new Map([[node.id, node]]),
    isConnecting: false,
    navigation: {},
    onClose: vi.fn(),
    onFocusHere: vi.fn(),
    onToggleConnectMode: vi.fn(),
    onSelectNeighbor: vi.fn(),
    onGraphChanged: vi.fn(),
  });

  it('acts on the real task for an agent task, so the task goes and not only its node', () => {
    const node = makeNode('Task', { id: 'task-1', entityType: 'agent_task', sourceRecordId: 'root-1', workState: 'done' });
    render(<ConstellationInspector {...baseProps(node)} />);
    expect(screen.getByRole('button', { name: 'Archive task' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete task' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('offers Remove from Pensieve, not a task action, for an item that exists only in the graph', () => {
    const node = makeNode('', { id: 'topic-1', entityType: 'topic', sourceRecordId: null });
    render(<ConstellationInspector {...baseProps(node)} />);
    expect(screen.queryByRole('button', { name: 'Archive task' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove from Pensieve' })).toBeTruthy();
  });

  it('hands a removal to the map, which closes the inspector and says what happened', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    try {
      const node = makeNode('Task', { id: 'task-1', entityType: 'agent_task', sourceRecordId: 'root-1', workState: 'done' });
      const onRemoved = vi.fn();
      render(<ConstellationInspector {...baseProps(node)} onRemoved={onRemoved} />);
      fireEvent.click(screen.getByRole('button', { name: 'Archive task' }));
      await vi.waitFor(() => expect(onRemoved).toHaveBeenCalledWith(expect.objectContaining({ id: 'task-1' }), 'Archived "Document cleanup".', undefined));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('ConstellationInspector header and tools layout', () => {
  function renderInspector(node: ConstellationNode) {
    return render(
      <ConstellationInspector
        node={node}
        connectedEdges={[]}
        nodeById={new Map([[node.id, node]])}
        isConnecting={false}
        navigation={{}}
        onClose={vi.fn()}
        onFocusHere={vi.fn()}
        onToggleConnectMode={vi.fn()}
        onSelectNeighbor={vi.fn()}
        onGraphChanged={vi.fn()}
      />,
    );
  }

  it('puts the status chip beside the type label in the header, not among the badges', () => {
    const { container } = renderInspector(makeNode('Summary', { workState: 'open' }));
    const typeRow = container.querySelector('.constellation-inspector__type-row');
    expect(typeRow).not.toBeNull();
    expect(typeRow?.querySelector('.pensieve-stat-pill')).not.toBeNull();
    expect(typeRow?.querySelector('.pensieve-stat-pill')?.textContent).toBe('Open');
    const badgeTexts = Array.from(container.querySelectorAll('.constellation-inspector__badges .pensieve-stat-pill')).map((pill) => pill.textContent);
    expect(badgeTexts).not.toContain('Open');
  });

  it('shares one row between the graph tools and the reply group, with the reply group after a divider', () => {
    const { container } = renderInspector(makeNode('Summary', { entityType: 'agent_task', workState: 'open' }));
    const tools = container.querySelector('.constellation-inspector__tools');
    expect(tools).not.toBeNull();
    const group = tools?.querySelector('.constellation-inspector__respond-group');
    expect(group).not.toBeNull();
    expect(group?.querySelector('.constellation-inspector__tools-divider')).not.toBeNull();
    expect(group?.querySelector('button[aria-label="Reply or follow up"]')).not.toBeNull();
    expect(container.querySelector('.constellation-inspector__section.constellation-inspector__respond')).toBeNull();
  });

  it('gives every icon tool an accessible name and an instant tooltip', () => {
    const { container } = renderInspector(makeNode('Summary', { workState: 'open' }));
    const iconButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('.basil-icon-btn'));
    expect(iconButtons.length).toBeGreaterThanOrEqual(5);
    for (const button of iconButtons) {
      expect(button.getAttribute('aria-label'), button.outerHTML).toBeTruthy();
      expect(button.hasAttribute('data-tooltip-instant'), button.outerHTML).toBe(true);
    }
  });
});

describe('ConstellationInspector latest result', () => {
  afterEach(() => {
    vi.mocked(fetchEntityDetails).mockResolvedValue(null);
  });

  function taskDetails(latestResult: EntityDetails['latest_result']): EntityDetails {
    return {
      entity_id: 'task-1',
      entity_type: 'agent_task',
      display_name: 'Weekly Status Consolidation',
      fields: [],
      attributes: [],
      owner_task: null,
      latest_result: latestResult,
    };
  }

  function renderTask(openTask = vi.fn()) {
    const node = makeNode('One-line preview that is cut off...', { id: 'task-1', entityType: 'agent_task', displayName: 'Weekly Status Consolidation', sourceRecordId: 'task-rec-1' });
    const view = render(
      <ConstellationInspector
        node={node}
        connectedEdges={[]}
        nodeById={new Map([[node.id, node]])}
        isConnecting={false}
        navigation={{ openTask }}
        onClose={vi.fn()}
        onFocusHere={vi.fn()}
        onToggleConnectMode={vi.fn()}
        onSelectNeighbor={vi.fn()}
        onGraphChanged={vi.fn()}
      />,
    );
    return { ...view, openTask };
  }

  it('replaces the one-line preview with the rendered latest result once the details load', async () => {
    vi.mocked(fetchEntityDetails).mockResolvedValue(
      taskDetails({ text: '## Answer\n\n- one\n- two', truncated: false, turn_id: 'task-rec-1', turn_number: 1, turn_count: 1, is_latest_turn: true, status: 'completed', timestamp: null }),
    );
    const { container } = renderTask();
    expect(container.querySelector('.constellation-inspector__summary')?.textContent).toContain('One-line preview');
    await waitFor(() => expect(screen.getByLabelText('Latest result')).toBeTruthy());
    expect(container.querySelector('h2')?.textContent).toBe('Answer');
    expect(container.textContent).not.toContain('One-line preview');
  });

  it('keeps the preview for a task that has no result text', async () => {
    vi.mocked(fetchEntityDetails).mockResolvedValue(taskDetails(null));
    const { container } = renderTask();
    await waitFor(() => expect(fetchEntityDetails).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('.constellation-inspector__details-status')).toBeNull());
    expect(screen.queryByLabelText('Latest result')).toBeNull();
    expect(container.querySelector('.constellation-inspector__summary')?.textContent).toContain('One-line preview');
  });

  it('opens the task window with the root task id from the full-result link when the text was cut', async () => {
    vi.mocked(fetchEntityDetails).mockResolvedValue(
      taskDetails({ text: 'Cut text', truncated: true, turn_id: 'task-rec-1', turn_number: 1, turn_count: 1, is_latest_turn: true, status: 'completed', timestamp: null }),
    );
    const { openTask } = renderTask();
    fireEvent.click(await screen.findByRole('button', { name: 'Open the full result' }));
    expect(openTask).toHaveBeenCalledWith('task-rec-1');
  });
});
