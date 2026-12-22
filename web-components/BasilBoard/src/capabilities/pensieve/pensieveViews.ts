import type { GraphViewSpec } from './pensieveApi';

export interface LensViewOption {
  id: string;
  label: string;
  spec: GraphViewSpec;
}

export type PensieveLayoutMode = 'grouped_cards' | 'table' | 'constellation';

export const DEFAULT_VIEWS: LensViewOption[] = [
  {
    id: 'open_work',
    label: 'All Open Work',
    spec: {
      title: 'All Open Work',
      layout: 'grouped_cards',
      entity_types: ['agent_task', 'checklist_item', 'todo'],
      work_states: ['open', 'in_progress', 'waiting_user', 'waiting_external'],
      group_by_mode: 'work_state',
      sort_mode: 'balanced',
      color_metric: 'work_state',
      include_edges: true,
    },
  },
  {
    id: 'waiting_on_user',
    label: 'Waiting on You',
    spec: {
      title: 'Waiting on You',
      layout: 'grouped_cards',
      entity_types: ['agent_task', 'checklist_item', 'todo'],
      waiting_on_user_only: true,
      group_by_mode: 'entity_type',
      sort_mode: 'recent',
      include_edges: true,
    },
  },
  {
    id: 'meetings_to_work',
    label: 'Meetings & Linked Work',
    spec: {
      title: 'Meetings and Linked Work',
      layout: 'grouped_cards',
      entity_types: ['meeting', 'todo', 'agent_task', 'checklist_item'],
      group_by_mode: 'entity_type',
      sort_mode: 'balanced',
      include_edges: true,
    },
  },
  {
    id: 'hubs_and_work',
    label: 'Contacts, Topics & Work',
    spec: {
      title: 'Contacts, Topics & Work',
      layout: 'grouped_cards',
      entity_types: ['topic', 'concept', 'contact', 'agent_task', 'todo', 'meeting', 'conversation', 'external_record'],
      group_by_mode: 'entity_type',
      sort_mode: 'balanced',
      include_edges: true,
    },
  },
  {
    id: 'all_work',
    label: 'All Work',
    spec: {
      title: 'All Work by State',
      layout: 'grouped_cards',
      entity_types: ['agent_task', 'checklist_item', 'todo'],
      group_by_mode: 'work_state',
      sort_mode: 'balanced',
      include_edges: true,
    },
  },
];

/** First page painted immediately; the loader then hydrates to BATCH_STEP in the background. */
export const INITIAL_BATCH_LIMIT = 36;
export const BATCH_STEP = 150;
export const MAX_PAGE_LIMIT = 500;
/** Card and table items pushed farther than this (a "Show more" page landing above) take their place at once instead of sweeping across the view. */
export const LIST_MAX_SLIDE_PX = 480;
/** At most this many departing items get a fading copy, so a large removal does not clone every row. */
export const LIST_MAX_LEAVING_COPIES = 24;

/** Next page size for "Show more": always at least one full step beyond the hydrated first page. */
export function nextPageLimit(current: number): number {
  return Math.min(MAX_PAGE_LIMIT, Math.max(current, BATCH_STEP) + BATCH_STEP);
}

/** Layout mode a spec asks for, or null when the spec names no layout this tab renders. */
export function layoutModeForSpec(layout: GraphViewSpec['layout']): PensieveLayoutMode | null {
  if (layout === 'table') return 'table';
  if (layout === 'constellation_3d' || layout === 'force_2d') return 'constellation';
  if (layout === 'grouped_cards') return 'grouped_cards';
  return null;
}
