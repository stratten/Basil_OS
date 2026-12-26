// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import EntityLinksSection from '../EntityLinksSection';
import * as graphApi from '../../../services/entityGraphApi';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('../../../services/api', () => ({
  isApiReady: () => true,
  request: vi.fn(),
}));
const bridgeMocks = vi.hoisted(() => ({
  openAgentTaskOrigin: vi.fn(),
  openDetachedAgentTask: vi.fn(),
  openExternalUrl: vi.fn(),
}));
vi.mock('../../../services/bridge', () => ({
  openAgentTaskOrigin: bridgeMocks.openAgentTaskOrigin,
  openDetachedAgentTask: bridgeMocks.openDetachedAgentTask,
  openExternalUrl: bridgeMocks.openExternalUrl,
}));
vi.mock('../../../services/entityGraphApi');
vi.mock('../../../services/websocket', () => ({
  wsManager: {
    subscribe: vi.fn(() => () => {}),
    onConnect: vi.fn(() => () => {}),
  },
}));

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function makeTaskEntity(id = 'ent-task-1', sourceRecordId = 'root-1'): graphApi.GraphEntity {
  return {
    id,
    entity_type: 'agent_task',
    display_name: 'Task 1',
    canonical_key: null,
    source_table: 'agent_tasks',
    source_record_id: sourceRecordId,
    summary: '',
    status: 'active',
    origin: 'system',
    last_actor: 'system',
    metadata: {},
  };
}

describe('EntityLinksSection', () => {
  it('hides the section when only self-owned checklist_item belongs_to edges exist', async () => {
    vi.mocked(graphApi.fetchTaskGraphContext).mockResolvedValue({
      task_entity: makeTaskEntity('ent-task-self', 'root-self'),
      neighborhood: {
        entity: makeTaskEntity('ent-task-self', 'root-self'),
        work_state: null,
        attributes: [],
        edges: [
          {
            id: 'edge-own-checklist',
            from_entity_id: 'ent-chk-1',
            to_entity_id: 'ent-task-self',
            edge_type: 'belongs_to',
            role: 'session',
            state: 'active',
            origin: 'system',
            last_actor: 'system',
            confidence: 1,
            reason: '',
            source_agent_task_id: null,
            metadata: {},
          },
        ],
        neighbors: {
          'ent-chk-1': {
            id: 'ent-chk-1',
            entity_type: 'checklist_item',
            display_name: 'Local task checklist item',
            canonical_key: null,
            source_table: 'agent_checklist_items',
            source_record_id: 'chk-1',
            summary: '',
            status: 'active',
            origin: 'system',
            last_actor: 'system',
            metadata: {},
          },
        },
      },
      related_work: [],
      annotations: [],
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(<EntityLinksSection rootTaskId="root-self" />);
      });
      await flush();

      expect(container.querySelector('.entity-links-overview')).toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('caps sidebar preview to 4 prioritized rows and opens BasilModalDialog with Accept/Dismiss/Undo controls', async () => {
    const fetchMock = vi.mocked(graphApi.fetchTaskGraphContext).mockResolvedValue({
      task_entity: makeTaskEntity('ent-task-1', 'root-1'),
      neighborhood: {
        entity: makeTaskEntity('ent-task-1', 'root-1'),
        work_state: null,
        attributes: [
          {
            id: 'attr-1',
            entity_id: 'ent-task-1',
            attr_key: 'priority',
            value_type: 'enum',
            value: 'high',
            state: 'active',
            origin: 'agent_auto',
            last_actor: 'agent',
            reason: 'Deadline this week',
          },
        ],
        edges: [
          {
            id: 'edge-auto',
            from_entity_id: 'ent-task-1',
            to_entity_id: 'ent-project',
            edge_type: 'belongs_to',
            role: 'project',
            state: 'active',
            origin: 'agent_auto',
            last_actor: 'agent',
            confidence: 0.95,
            reason: 'Matched Q4 Launch',
            source_agent_task_id: 'root-1',
            metadata: {},
          },
          {
            id: 'edge-sugg',
            from_entity_id: 'ent-task-1',
            to_entity_id: 'ent-meeting',
            edge_type: 'relates_to',
            role: '',
            state: 'suggested',
            origin: 'agent_suggested',
            last_actor: 'agent',
            confidence: 0.6,
            reason: 'Possible meeting match',
            source_agent_task_id: 'root-1',
            metadata: {},
          },
        ],
        neighbors: {
          'ent-project': {
            id: 'ent-project',
            entity_type: 'project',
            display_name: 'Q4 Launch',
            canonical_key: 'project:q4 launch',
            source_table: null,
            source_record_id: null,
            summary: '',
            status: 'active',
            origin: 'agent_auto',
            last_actor: 'agent',
            metadata: {},
          },
          'ent-meeting': {
            id: 'ent-meeting',
            entity_type: 'meeting',
            display_name: 'Q4 Sync',
            canonical_key: null,
            source_table: 'meetings',
            source_record_id: 'mtg-1',
            summary: '',
            status: 'active',
            origin: 'system',
            last_actor: 'system',
            metadata: {},
          },
        },
      },
      related_work: [
        {
          id: 'rel-1',
          entity_type: 'agent_task',
          display_name: 'Parallel Audit',
          source_table: 'agent_tasks',
          source_record_id: 'root-2',
          work_state: 'waiting_user',
          waiting_on_user: true,
          owner_session_id: 'root-2',
          edge_type: 'belongs_to',
          edge_reason: '',
        },
        {
          id: 'rel-2',
          entity_type: 'todo',
          display_name: 'Review checklist notes',
          source_table: 'todo_items',
          source_record_id: 'todo-2',
          work_state: 'open',
          waiting_on_user: false,
          owner_session_id: null,
          edge_type: 'relates_to',
          edge_reason: '',
        },
      ],
      annotations: [
        {
          id: 'ann-1',
          from_entity_id: 'ent-other',
          to_entity_id: 'ent-task-1',
          reason: 'Already sent updated numbers',
          from_display_name: 'Finance Session',
          created_at: '2026-12-14T00:00:00Z',
        },
      ],
    });
    const reviewMock = vi.mocked(graphApi.reviewGraphEdge).mockResolvedValue({
      edge: {
        id: 'edge-auto',
        from_entity_id: 'ent-task-1',
        to_entity_id: 'ent-project',
        edge_type: 'belongs_to',
        role: 'project',
        state: 'undone',
        origin: 'agent_auto',
        last_actor: 'user',
        confidence: 0.95,
        reason: 'Matched Q4 Launch',
        source_agent_task_id: 'root-1',
        metadata: {},
      },
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(<EntityLinksSection rootTaskId="root-1" />);
      });
      await flush();

      const previewItems = container.querySelectorAll('.entity-links-overview__row');
      expect(previewItems.length).toBe(4);
      expect(container.textContent).toContain('1 suggested');
      expect(container.textContent).toContain('Show all 6');

      // The section is a folded bar until the reader opens it from the title row.
      const dockToggle = container.querySelector<HTMLButtonElement>('.overview-dock-section__toggle')!;
      expect(dockToggle.getAttribute('aria-expanded')).toBe('false');
      expect(dockToggle.textContent).toContain('Shared Work & Links');
      expect(dockToggle.textContent).toContain('6 items');
      await act(async () => {
        dockToggle.click();
      });
      expect(dockToggle.getAttribute('aria-expanded')).toBe('true');

      // Open full modal via "Show all 6"
      const showAllBtn = container.querySelector<HTMLButtonElement>('.entity-links-overview__open')!;
      await act(async () => {
        showAllBtn.click();
      });

      const modal = document.body.querySelector<HTMLElement>('[data-testid="entity-links-modal"]')!;
      expect(modal).not.toBeNull();
      expect(modal.textContent).toContain('Q4 Launch');
      expect(modal.textContent).toContain('Q4 Sync');
      expect(modal.textContent).toContain('Accept');
      expect(modal.textContent).toContain('Dismiss');

      const undoButton = Array.from(modal.querySelectorAll('button')).find(
        (btn) => btn.textContent?.trim() === 'Undo',
      );
      expect(undoButton).toBeTruthy();

      await act(async () => {
        undoButton!.click();
      });
      await flush();

      expect(reviewMock).toHaveBeenCalledWith('edge-auto', 'undo');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('disambiguates overlapping checklist items with parent task titles and navigates on click', async () => {
    bridgeMocks.openAgentTaskOrigin.mockReset();
    vi.mocked(graphApi.fetchTaskGraphContext).mockResolvedValue({
      task_entity: makeTaskEntity('ent-task-nav', 'root-nav'),
      neighborhood: {
        entity: makeTaskEntity('ent-task-nav', 'root-nav'),
        work_state: null,
        attributes: [],
        edges: [],
        neighbors: {},
      },
      related_work: [
        {
          id: 'rel-1',
          entity_type: 'checklist_item',
          display_name: 'Confirm next steps',
          source_table: 'agent_checklist_items',
          source_record_id: 'ci-101',
          work_state: 'waiting_user',
          waiting_on_user: true,
          owner_session_id: 'root-other-1',
          owner_task_title: 'Alpha Launch Plan',
          edge_type: 'touches',
          edge_reason: 'shared anchor',
        },
        {
          id: 'rel-2',
          entity_type: 'checklist_item',
          display_name: 'Confirm next steps',
          source_table: 'agent_checklist_items',
          source_record_id: 'ci-102',
          work_state: 'open',
          waiting_on_user: false,
          owner_session_id: 'root-other-2',
          owner_task_title: 'Beta Release Audit',
          edge_type: 'touches',
          edge_reason: 'shared anchor',
        },
      ],
      annotations: [],
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(<EntityLinksSection rootTaskId="root-nav" />);
      });
      await flush();

      expect(container.textContent).toContain('Task: Alpha Launch Plan');
      expect(container.textContent).toContain('Task: Beta Release Audit');

      const openModalBtn = container.querySelector<HTMLButtonElement>('.entity-links-overview__open')!;
      await act(async () => {
        openModalBtn.click();
      });

      const modal = document.body.querySelector<HTMLElement>('[data-testid="entity-links-modal"]')!;
      expect(modal.textContent).toContain('Task: Alpha Launch Plan');
      const linkBtn = Array.from(modal.querySelectorAll<HTMLButtonElement>('.entity-links-row-link'))[0];
      await act(async () => {
        linkBtn.click();
      });

      expect(bridgeMocks.openDetachedAgentTask).toHaveBeenCalledWith('root-other-1');
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
