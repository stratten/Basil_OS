import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ConstellationInspector from '../ConstellationInspector';
import type { ConstellationEdge, ConstellationNode } from '../constellationScene';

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
});
