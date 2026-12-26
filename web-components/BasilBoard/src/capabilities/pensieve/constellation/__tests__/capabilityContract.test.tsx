import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphNavigationAdapter } from '@shared/graph/types';
import { CAPABILITIES, capabilityKeyForEntityType, offeredOn, type PensieveSurface } from '../../capabilityRegistry';
import { fetchEntityDetails, type EntityDetails } from '../../entityDetailsApi';
import ConstellationInspector from '../ConstellationInspector';
import ConstellationNodeActionMenu from '../ConstellationNodeActionMenu';
import type { ConstellationNode } from '../constellationScene';

vi.mock('../../entityDetailsApi', () => ({ fetchEntityDetails: vi.fn() }));
vi.mock('../../GraphEntityReplyPanel', () => ({ default: () => null }));

const NAVIGATION: GraphNavigationAdapter = {
  openTask: vi.fn(),
  openTodo: vi.fn(),
  openMeeting: vi.fn(),
  openConversation: vi.fn(),
  openExternalUrl: vi.fn(),
};

const GRAPH_NATIVE: ReadonlySet<string> = new Set(['topic', 'concept', 'contact', 'external_record', 'vendor']);

function makeNode(overrides: Partial<ConstellationNode>): ConstellationNode {
  return {
    id: 'n1',
    entityType: 'topic',
    displayName: 'Thing',
    sourceRecordId: null,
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

function detailsFor(fixture: Fixture): EntityDetails {
  const graphNative = GRAPH_NATIVE.has(fixture.entityType);
  const editable = fixture.editable !== false;
  return {
    entity_id: 'n1',
    entity_type: fixture.entityType,
    display_name: 'Thing',
    fields: fixture.status ? [{ key: 'status', label: 'Status', value: fixture.status, kind: 'text' }] : [],
    attributes: [],
    owner_task: null,
    record: {
      graph_native: graphNative,
      source_table: graphNative ? null : 'source_table',
      source_record_id: graphNative ? null : 'rec-1',
      revision: 3,
      archived: false,
      root_task_id: 'root-1',
      removed_from_graph: false,
      aliases_editable: graphNative && editable,
    },
    editable_fields: editable
      ? [{ key: graphNative ? 'display_name' : 'title', label: graphNative ? 'Name' : 'Title', kind: 'text', value: 'Thing', max_length: 200, options: null }]
      : [],
    aliases: [],
  };
}

interface Fixture {
  name: string;
  entityType: string;
  node: Partial<ConstellationNode>;
  status: string | null;
  /** False for a type whose fields Pensieve does not edit (an external record). */
  editable?: boolean;
  /** Capabilities the registry lists for this type that this particular state cannot draw, each with the reason. */
  notDrawn: Record<string, string>;
}

const LINKED_ROW = 'needs a linked row, covered by NeighborDataControls.test.tsx';

const FIXTURES: Fixture[] = [
  {
    name: 'a checklist item waiting on the owner',
    entityType: 'checklist_item',
    node: { entityType: 'checklist_item', sourceRecordId: 'item-1', workState: 'waiting_user' },
    status: 'waiting_user',
    notDrawn: { ask_again: 'only for a dropped item, drawn by the next fixture', remove_link: LINKED_ROW },
  },
  {
    name: 'a dropped checklist item',
    entityType: 'checklist_item',
    node: { entityType: 'checklist_item', sourceRecordId: 'item-1', workState: 'dropped' },
    status: 'dropped',
    notDrawn: { dismiss: 'only for a waiting item', offer_todo: 'only for a waiting item', remove_link: LINKED_ROW },
  },
  {
    name: 'a finished agent task',
    entityType: 'agent_task',
    node: { entityType: 'agent_task', sourceRecordId: 'root-1', workState: 'done' },
    status: null,
    notDrawn: {},
  },
  {
    name: 'an open To-Do',
    entityType: 'todo',
    node: { entityType: 'todo', sourceRecordId: 'todo-1' },
    status: 'open',
    notDrawn: {},
  },
  {
    name: 'a meeting',
    entityType: 'meeting',
    node: { entityType: 'meeting', sourceRecordId: 'meeting-1' },
    status: null,
    notDrawn: {},
  },
  {
    name: 'a conversation',
    entityType: 'conversation',
    node: { entityType: 'conversation', sourceRecordId: 'conv-1' },
    status: null,
    notDrawn: {},
  },
  {
    name: 'a topic',
    entityType: 'topic',
    node: { entityType: 'topic' },
    status: null,
    notDrawn: {},
  },
  {
    name: 'a concept',
    entityType: 'concept',
    node: { entityType: 'concept' },
    status: null,
    notDrawn: {},
  },
  {
    name: 'a contact',
    entityType: 'contact',
    node: { entityType: 'contact' },
    status: null,
    notDrawn: {},
  },
  {
    name: 'an external record',
    entityType: 'external_record',
    node: { entityType: 'external_record', openUrl: 'https://example.com/record/1', canonicalKey: 'https://example.com/record/1' },
    status: null,
    editable: false,
    notDrawn: {},
  },
  {
    name: 'an owner-defined type',
    entityType: 'vendor',
    node: { entityType: 'vendor' },
    status: null,
    notDrawn: {},
  },
];

const drawn = () =>
  Array.from(new Set(Array.from(document.querySelectorAll('[data-capability]')).map((element) => element.getAttribute('data-capability') as string))).sort();

function expectedFor(fixture: Fixture, surface: PensieveSurface): string[] {
  return offeredOn(fixture.entityType, surface)
    .map((capability) => capability.key)
    .filter((key) => !(key in fixture.notDrawn))
    .sort();
}

beforeEach(() => {
  vi.mocked(fetchEntityDetails).mockReset();
});

afterEach(() => cleanup());

describe('the capability registry and the Pensieve surfaces', () => {
  it('has a fixture for every entity type the registry lists', () => {
    const covered = new Set(FIXTURES.map((fixture) => capabilityKeyForEntityType(fixture.entityType)));
    expect([...covered].sort()).toEqual(Object.keys(CAPABILITIES).sort());
  });

  it('only excuses a capability the registry actually lists for that type', () => {
    for (const fixture of FIXTURES) {
      const listed = new Set(offeredOn(fixture.entityType, 'inspector').concat(offeredOn(fixture.entityType, 'menu')).map((capability) => capability.key));
      for (const key of Object.keys(fixture.notDrawn)) expect({ fixture: fixture.name, key, listed: listed.has(key) }).toEqual({ fixture: fixture.name, key, listed: true });
    }
  });

  describe.each(FIXTURES)('$name', (fixture) => {
    it('draws exactly the capabilities the registry lists for the inspector', async () => {
      vi.mocked(fetchEntityDetails).mockResolvedValue(detailsFor(fixture));
      const node = makeNode(fixture.node);
      render(
        <ConstellationInspector
          node={node}
          connectedEdges={[]}
          nodeById={new Map([[node.id, node]])}
          isConnecting={false}
          navigation={NAVIGATION}
          onClose={vi.fn()}
          onFocusHere={vi.fn()}
          onToggleConnectMode={vi.fn()}
          onSelectNeighbor={vi.fn()}
          onGraphChanged={vi.fn()}
        />,
      );
      await waitFor(() => expect(drawn()).toEqual(expectedFor(fixture, 'inspector')));
    });

    it('draws exactly the capabilities the registry lists for the right-click menu', async () => {
      vi.mocked(fetchEntityDetails).mockResolvedValue(detailsFor(fixture));
      render(
        <ConstellationNodeActionMenu
          node={makeNode(fixture.node)}
          anchor={{ x: 10, y: 10 }}
          viewportSize={{ width: 800, height: 600 }}
          navigation={NAVIGATION}
          onInspect={vi.fn()}
          onFocusHere={vi.fn()}
          onRemoved={vi.fn()}
          onClose={vi.fn()}
        />,
      );
      await waitFor(() => expect(drawn()).toEqual(expectedFor(fixture, 'menu')));
    });
  });
});
