import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ConstellationInspector from '../ConstellationInspector';
import ConstellationNodeRemoval from '../ConstellationNodeRemoval';
import type { ConstellationNode } from '../constellationScene';
import { removeEntityFromPensieve } from '@shared/graph/entityGraphApi';
import { fetchEntityDetails, type EntityDetails } from '../../entityDetailsApi';
import { formatDetailValue, relativeAge } from '../../entityDetailsFormat';

vi.mock('../../entityDetailsApi', () => ({ fetchEntityDetails: vi.fn() }));
vi.mock('@shared/graph/entityGraphApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/graph/entityGraphApi')>()),
  removeEntityFromPensieve: vi.fn(),
  restoreEntityToPensieve: vi.fn(),
}));

function makeNode(overrides: Partial<ConstellationNode> = {}): ConstellationNode {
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
    degree: 0,
    ring: 1,
    radius: 12,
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

function renderInspector(node: ConstellationNode, extra: Partial<React.ComponentProps<typeof ConstellationInspector>> = {}) {
  const props = {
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
    ...extra,
  };
  render(<ConstellationInspector {...props} />);
  return props;
}

const DETAILS: EntityDetails = {
  entity_id: 'item-1',
  entity_type: 'checklist_item',
  display_name: 'Send the agenda',
  fields: [
    { key: 'created_at', label: 'Created', value: '2026-02-03T04:05:06Z', kind: 'datetime' },
    { key: 'required', label: 'Required', value: true, kind: 'boolean' },
    { key: 'priority_num', label: 'Priority', value: 4, kind: 'number' },
  ],
  attributes: [{ key: 'deal_size', label: 'Deal size', value: 12000, value_type: 'number' }],
  owner_task: {
    id: 'root-1',
    entity_id: 'task-entity-1',
    title: 'Prepare the quarterly review',
    status: 'processing',
    is_open: true,
    created_at: '2026-02-01T00:00:00Z',
    last_activity_at: '2026-02-03T00:00:00Z',
    archived: false,
  },
};

describe('ConstellationInspector icon actions', () => {
  beforeEach(() => {
    vi.mocked(fetchEntityDetails).mockReset();
    vi.mocked(fetchEntityDetails).mockResolvedValue(null);
  });

  it('draws every action as an icon-only button with its name, a tooltip, and no pause', () => {
    renderInspector(makeNode({ entityType: 'client', sourceRecordId: null }));
    for (const name of ['Focus here', 'Connect on map', 'Add link', 'Attributes', 'Merge', 'Remove from Pensieve']) {
      const button = screen.getByRole('button', { name });
      expect(button.textContent).toBe('');
      expect(button.querySelector('svg')).toBeTruthy();
      expect(button.getAttribute('title')).toBeTruthy();
      expect(button.hasAttribute('data-tooltip-instant')).toBe(true);
    }
  });

  it('keeps Reply or follow up as an icon for a replyable item, and the toggles report their state', () => {
    const { onToggleConnectMode, onFocusHere } = renderInspector(makeNode());
    const reply = screen.getByRole('button', { name: 'Reply or follow up' });
    expect(reply.textContent).toBe('');
    expect(reply.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Connect on map' }));
    expect(onToggleConnectMode).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Focus here' }));
    expect(onFocusHere).toHaveBeenCalledTimes(1);
    const link = screen.getByRole('button', { name: 'Add link' });
    expect(link.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(link);
    expect(screen.getByRole('button', { name: 'Add link' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('shows Cancel connect while connecting', () => {
    renderInspector(makeNode(), { isConnecting: true });
    expect(screen.getByRole('button', { name: 'Cancel connect' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('removes a graph-only item in one click, with no confirmation, and hands the host an Undo', async () => {
    vi.mocked(removeEntityFromPensieve).mockResolvedValue({ removed: true } as never);
    const onRemoved = vi.fn();
    renderInspector(makeNode({ entityType: 'topic', sourceRecordId: null, displayName: 'Stale topic' }), { onRemoved });
    fireEvent.click(screen.getByRole('button', { name: 'Remove from Pensieve' }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(removeEntityFromPensieve).toHaveBeenCalledWith('item-1');
    expect(onRemoved.mock.calls[0][1]).toBe('Removed "Stale topic" from Pensieve.');
    expect(typeof onRemoved.mock.calls[0][2]).toBe('function');
  });

  it('keeps the record delete confirmation spelled out in words', () => {
    renderInspector(makeNode({ entityType: 'checklist_item', sourceRecordId: 'rec-1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete item' }));
    expect(screen.getByRole('button', { name: 'Delete' }).textContent).toBe('Delete');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });

  it('draws the task removal buttons as icons in the inspector and as words everywhere else', () => {
    renderInspector(makeNode({ id: 'task-1', entityType: 'agent_task', sourceRecordId: 'root-1', workState: 'done' }));
    expect(screen.getByRole('button', { name: 'Archive task' }).textContent).toBe('');
    expect(screen.getByRole('button', { name: 'Delete task' }).textContent).toBe('');
  });
});

describe('ConstellationNodeRemoval variants', () => {
  it('draws labeled buttons by default', () => {
    render(<ConstellationNodeRemoval node={makeNode({ entityType: 'agent_task', sourceRecordId: 'root-1', workState: 'done' })} onRemoved={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Archive task' }).textContent).toBe('Archive task');
    expect(screen.getByRole('button', { name: 'Delete task' }).textContent).toBe('Delete task');
  });

  it('draws icon buttons that keep the disabled hint while a task is running', () => {
    render(<ConstellationNodeRemoval variant="icon" node={makeNode({ entityType: 'agent_task', sourceRecordId: 'root-1', workState: 'in_progress' })} onRemoved={vi.fn()} />);
    const archive = screen.getByRole('button', { name: 'Archive task' }) as HTMLButtonElement;
    expect(archive.disabled).toBe(true);
    expect(archive.title).toBe('Stop the task before archiving it.');
    expect(archive.hasAttribute('data-tooltip-instant')).toBe(true);
  });
});

describe('ConstellationInspector details', () => {
  beforeEach(() => {
    vi.mocked(fetchEntityDetails).mockReset();
  });

  it('shows only the fields the backend found, with attributes and the owning task', async () => {
    vi.mocked(fetchEntityDetails).mockResolvedValue(DETAILS);
    const openTask = vi.fn();
    renderInspector(makeNode(), { navigation: { openTask } });
    expect(screen.getByRole('status').textContent).toContain('Loading details');
    await waitFor(() => expect(screen.getByText('Created')).toBeTruthy());
    expect(screen.getByText('Required').nextElementSibling?.textContent).toBe('Yes');
    expect(screen.getByText('Priority').nextElementSibling?.textContent).toBe('4');
    expect(screen.queryByText('Waiting on')).toBeNull();
    expect(screen.getByText('Deal size').nextElementSibling?.textContent).toBe('12000');
    fireEvent.click(screen.getByRole('button', { name: 'Prepare the quarterly review' }));
    expect(openTask).toHaveBeenCalledWith('root-1');
    expect(screen.getByText('Task status').nextElementSibling?.textContent).toBe('processing (open)');
  });

  it('shows nothing when the call fails, and refetches for the same item when its state changes', async () => {
    vi.mocked(fetchEntityDetails).mockResolvedValue(null);
    const node = makeNode();
    const { rerender } = render(
      <ConstellationInspector node={node} connectedEdges={[]} nodeById={new Map([[node.id, node]])} isConnecting={false} navigation={{}} onClose={vi.fn()} onFocusHere={vi.fn()} onToggleConnectMode={vi.fn()} onSelectNeighbor={vi.fn()} onGraphChanged={vi.fn()} />,
    );
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(screen.queryByText('Details')).toBeNull();
    expect(fetchEntityDetails).toHaveBeenCalledTimes(1);
    const changed = { ...node, workState: 'done' };
    rerender(
      <ConstellationInspector node={changed} connectedEdges={[]} nodeById={new Map([[changed.id, changed]])} isConnecting={false} navigation={{}} onClose={vi.fn()} onFocusHere={vi.fn()} onToggleConnectMode={vi.fn()} onSelectNeighbor={vi.fn()} onGraphChanged={vi.fn()} />,
    );
    await waitFor(() => expect(fetchEntityDetails).toHaveBeenCalledTimes(2));
  });

  it('puts the item\'s archive and delete in the header just before the open button, and lists Edit before Details', async () => {
    vi.mocked(fetchEntityDetails).mockResolvedValue({
      ...DETAILS,
      record: { source_table: 'agent_checklist_items', source_record_id: 'rec-1', revision: 2, aliases_editable: false },
      editable_fields: [
        { key: 'title', label: 'Title', kind: 'text', value: 'Send the agenda', max_length: 500, options: null },
        { key: 'waiting_on', label: 'Waiting on', kind: 'text', value: '', max_length: 200, options: null },
      ],
      aliases: [],
    } as unknown as EntityDetails);
    const node = makeNode({ entityType: 'agent_task', sourceRecordId: 'root-1', workState: 'done' });
    const { container } = render(
      <ConstellationInspector node={node} connectedEdges={[]} nodeById={new Map([[node.id, node]])} isConnecting={false} navigation={{ openTask: vi.fn() }} onClose={vi.fn()} onFocusHere={vi.fn()} onToggleConnectMode={vi.fn()} onSelectNeighbor={vi.fn()} onGraphChanged={vi.fn()} />,
    );
    await screen.findByText('Edit');
    const header = container.querySelector('.constellation-inspector__header') as HTMLElement;
    const names = Array.from(header.querySelectorAll('button')).map((button) => button.getAttribute('aria-label'));
    expect(names.slice(0, 3)).toEqual(['Archive task', 'Delete task', `Open ${node.displayName} in a separate window`]);
    expect(container.querySelector('[aria-label="Data"]')).toBeNull();
    const position = (text: string) => (screen.getByText(text).compareDocumentPosition(screen.getByText('Details')) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(position('Edit')).toBe(true);
  });

  it('asks about a delete in the header on a full-width line under the name', () => {
    vi.mocked(fetchEntityDetails).mockResolvedValue(null);
    const node = makeNode({ entityType: 'agent_task', sourceRecordId: 'root-1', workState: 'done' });
    const { container } = render(
      <ConstellationInspector node={node} connectedEdges={[]} nodeById={new Map([[node.id, node]])} isConnecting={false} navigation={{}} onClose={vi.fn()} onFocusHere={vi.fn()} onToggleConnectMode={vi.fn()} onSelectNeighbor={vi.fn()} onGraphChanged={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete task' }));
    const header = container.querySelector('.constellation-inspector__header') as HTMLElement;
    expect(header.querySelector('.constellation-removal__confirm')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Archive task' })).toBeNull();
  });

  it('fetches the details once and gives every sibling its own React key, so the loaded editor cannot duplicate the details section', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      vi.mocked(fetchEntityDetails).mockResolvedValue({
        ...DETAILS,
        record: { source_table: 'agent_checklist_items', source_record_id: 'rec-1', revision: 2, aliases_editable: false },
        editable_fields: [
        { key: 'title', label: 'Title', kind: 'text', value: 'Send the agenda', max_length: 500, options: null },
        { key: 'waiting_on', label: 'Waiting on', kind: 'text', value: '', max_length: 200, options: null },
      ],
        aliases: [],
      } as unknown as EntityDetails);
      const node = makeNode();
      render(
        <ConstellationInspector node={node} connectedEdges={[]} nodeById={new Map([[node.id, node]])} isConnecting={false} navigation={{}} onClose={vi.fn()} onFocusHere={vi.fn()} onToggleConnectMode={vi.fn()} onSelectNeighbor={vi.fn()} onGraphChanged={vi.fn()} />,
      );
      await screen.findByText('Edit');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(fetchEntityDetails).toHaveBeenCalledTimes(1);
      expect(screen.queryAllByText('Loading details...')).toHaveLength(0);
      expect(errors.mock.calls.filter((call) => String(call[0]).includes('same key'))).toEqual([]);
    } finally {
      errors.mockRestore();
    }
  });
});

describe('detail formatting', () => {
  const NOW = Date.parse('2026-02-10T00:00:00Z');

  it('describes how long ago a time was, and nothing for the future or a bad value', () => {
    expect(relativeAge('2026-02-09T23:59:40Z', NOW)).toBe('just now');
    expect(relativeAge('2026-02-09T23:30:00Z', NOW)).toBe('30 min ago');
    expect(relativeAge('2026-02-09T20:00:00Z', NOW)).toBe('4 hr ago');
    expect(relativeAge('2026-02-09T00:00:00Z', NOW)).toBe('1 day ago');
    expect(relativeAge('2026-01-01T00:00:00Z', NOW)).toBe('40 days ago');
    expect(relativeAge('2025-06-01T00:00:00Z', NOW)).toBe('8 months ago');
    expect(relativeAge('2020-01-01T00:00:00Z', NOW)).toBe('6 years ago');
    expect(relativeAge('2026-03-01T00:00:00Z', NOW)).toBeNull();
    expect(relativeAge('not a date', NOW)).toBeNull();
  });

  it('formats each kind of value', () => {
    expect(formatDetailValue({ kind: 'boolean', value: false }).text).toBe('No');
    expect(formatDetailValue({ kind: 'number', value: 3 }).text).toBe('3');
    expect(formatDetailValue({ kind: 'text', value: 'hello' })).toEqual({ text: 'hello', age: null });
    const when = formatDetailValue({ kind: 'datetime', value: '2026-02-03T04:05:06Z' }, NOW);
    expect(when.text).toContain('2026');
    expect(when.age).toBe('6 days ago');
    expect(formatDetailValue({ kind: 'datetime', value: 'bogus' })).toEqual({ text: 'bogus', age: null });
  });

  it('writes a date-only value as the calendar day it names, with no age and no shift for the time zone', () => {
    const dmy = formatDetailValue({ kind: 'date', value: '2026-02-03' }, NOW, { style: 'absolute', dateFormat: 'dmy_numeric', timeFormat: '24h' });
    expect(dmy).toEqual({ text: '03/02/2026', age: null });
    expect(formatDetailValue({ kind: 'date', value: '2026-12-31' }, NOW, { style: 'absolute', dateFormat: 'dmy_numeric', timeFormat: '24h' }).text).toBe('31/12/2026');
    expect(formatDetailValue({ kind: 'date', value: 'bogus' })).toEqual({ text: 'bogus', age: null });
  });

  it('writes a time in the format chosen in Settings, with the date and year even when the style is relative', () => {
    const ymd = formatDetailValue({ kind: 'datetime', value: '2026-02-03T12:00:00' }, NOW, { style: 'relative', dateFormat: 'ymd_numeric', timeFormat: '24h' });
    expect(ymd.text).toBe('2026-02-03 12:00');
    const dmy = formatDetailValue({ kind: 'datetime', value: '2026-02-03T12:00:00' }, NOW, { style: 'absolute', dateFormat: 'dmy_numeric', timeFormat: '24h' });
    expect(dmy.text).toBe('03/02/2026 12:00');
  });
});
