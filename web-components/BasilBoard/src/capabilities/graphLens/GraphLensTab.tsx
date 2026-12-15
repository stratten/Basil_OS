import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CollapsibleRegion from '@shared/disclosure/CollapsibleRegion';
import { AnchoredPopoverModal } from '@shared/popover/AnchoredPopoverModal';
import { BasilModalDialog } from '@shared/dialogs/BasilModalDialog';
import EntitySchemaManager from '@shared/graph/EntitySchemaManager';
import TokenizedSelect, { type TokenizedSelectOption } from '@shared/inputs/TokenizedSelect';
import { Switch } from '@shared/inputs/Switch';
import '@shared/inputs/switch.css';
import {
  enqueueAgentTaskOriginNavigation,
  openConversationThreadWindow,
  openDetachedAgentTaskWindow,
  openExternalUrl,
  openMeetingWorkspace,
} from '../../services/bridge';
import { basilBoardWebSocket } from '../../services/websocket';
import {
  GRAPH_LENS_OPEN_VIEW_EVENT,
  consumePendingGraphLensViewId,
  deleteSavedGraphView,
  listSavedGraphViews,
  queryGraphView,
  refreshSavedGraphView,
  saveGraphView,
  submitGraphLensAgentPrompt,
  type AttributeDefinitionItem,
  type GraphViewNode,
  type GraphViewNodeLink,
  type GraphViewResult,
  type GraphViewSpec,
  type SavedGraphView,
} from './graphLensApi';
import {
  cancelHistoricalGraphRelink,
  fetchHistoricalGraphRelinkProgress,
  startHistoricalGraphRelink,
} from '@shared/graph/entityGraphApi';
import type { HistoricalRelinkProgress } from '@shared/graph/types';
import ConstellationView from './ConstellationView';
import GraphLensSteeringBar, { type SteeringFeedback } from './GraphLensSteeringBar';
import './GraphLensTab.css';

interface LensViewOption {
  id: string;
  label: string;
  spec: GraphViewSpec;
}

interface FocusedEntityFilter {
  id: string;
  displayName: string;
  entityType: string;
}

const DEFAULT_VIEWS: LensViewOption[] = [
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

const INITIAL_BATCH_LIMIT = 36;
const BATCH_STEP = 150;
const MAX_PAGE_LIMIT = 500;
const SEARCH_DEBOUNCE_MS = 200;

const ENTITY_TYPE_LABELS: Record<string, string> = {
  agent_task: 'Agent task',
  checklist_item: 'Checklist item',
  todo: 'To-do',
  meeting: 'Meeting',
  conversation: 'Conversation',
  contact: 'Contact',
  external_record: 'External link',
};

const WORK_STATE_LABELS: Record<string, string> = {
  open: 'Open',
  in_progress: 'In progress',
  waiting_user: 'Waiting on you',
  waiting_external: 'Waiting on others',
  done: 'Done',
  canceled: 'Canceled',
  archived: 'Archived',
  untracked: 'Untracked',
};

const EDGE_TYPE_LABELS: Record<string, string> = {
  belongs_to: 'Belongs to',
  touches: 'Touches',
  derived_from: 'From',
  relates_to: 'Related to',
  annotates: 'Note on',
  blocks: 'Blocks',
  duplicates: 'Duplicates',
  supersedes: 'Supersedes',
  handoff_proposed: 'Handoff',
  mentions: 'Mentions',
};

const LIVE_REFRESH_EVENT_TYPES = new Set([
  'entity_graph_updated',
  'agent_checklist_updated',
  'agent_task_result',
  'agent_task_created',
  'agent_task_canceled',
  'agent_tasks_changed',
  'agent_task_outcome_update',
  'agent_task_title',
  'todo_created',
  'todo_updated',
  'todo_deleted',
  'todos_changed',
  'meeting_updated',
]);

const INLINE_LINK_LIMIT_CARD = 3;
const INLINE_LINK_LIMIT_TABLE = 2;
const LIVE_REFRESH_DEBOUNCE_MS = 250;

/** Determine whether an incoming WebSocket event can plausibly affect the currently filtered Work Map view. */
function isEventRelevantToSpec(
  eventType: string,
  payload: Record<string, unknown>,
  spec: GraphViewSpec,
): boolean {
  const allowedTypes = spec.entity_types ?? [];
  const allowsAny = allowedTypes.length === 0;
  const allows = (typeKey: string) => allowsAny || allowedTypes.includes(typeKey);

  if (eventType === 'entity_graph_updated' || typeof payload?.entity_id === 'string') {
    const evtEntityType = typeof payload?.entity_type === 'string' ? payload.entity_type : null;
    if (evtEntityType && !allowsAny && !allowedTypes.includes(evtEntityType)) {
      // Edge mutations may still connect to an allowed entity, so allow graph edge events through.
      if (eventType !== 'entity_graph_updated') return false;
    }
    return true;
  }
  if (eventType === 'meeting_updated') {
    return allows('meeting');
  }
  if (eventType.startsWith('todo_') || eventType === 'todos_changed' || typeof payload?.todo_id === 'string') {
    return allows('todo');
  }
  if (
    eventType.startsWith('agent_task')
    || eventType === 'agent_checklist_updated'
    || typeof payload?.agent_task_id === 'string'
  ) {
    return allows('agent_task') || allows('checklist_item');
  }
  return LIVE_REFRESH_EVENT_TYPES.has(eventType);
}

/** Stable structural fingerprint of everything rendered in a GraphViewResult so no-op silent refreshes never replace React state or trigger downstream re-renders. */
function computeGraphViewResultFingerprint(res: GraphViewResult): string {
  const nodeSig = res.nodes.map((n) => [
    n.id,
    n.display_name,
    n.entity_type,
    n.work_state ?? '',
    n.waiting_on_user ? 1 : 0,
    n.degree,
    n.summary ?? '',
    n.due_at ?? '',
    n.hop_distance ?? '',
    n.is_overdue ? 1 : 0,
    n.is_stale_external ? 1 : 0,
    n.has_local_work_links === undefined ? '' : (n.has_local_work_links ? 1 : 0),
    n.attributes,
    n.links?.map((l) => `${l.edge_id}:${l.entity_id}:${l.edge_type}:${l.state}:${l.display_name}`) ?? [],
  ]);
  const edgeSig = res.edges.map((e) => [e.id, e.from_entity_id, e.to_entity_id, e.edge_type, e.state]);
  return JSON.stringify({
    nodes: nodeSig,
    edges: edgeSig,
    stats: res.stats,
    coverage_warnings: res.coverage_warnings,
    freshness: res.freshness ?? null,
    render_rules: res.spec?.render_rules ?? null,
  });
}

function formatEntityType(value: string): string {
  return (
    ENTITY_TYPE_LABELS[value] ??
    value
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (char) => char.toUpperCase())
  );
}

function formatAttributeCellValue(rawVal: unknown): string {
  if (rawVal === null || rawVal === undefined || rawVal === '') {
    return '—';
  }
  if (typeof rawVal === 'boolean') {
    return rawVal ? 'Yes' : 'No';
  }
  if (Array.isArray(rawVal)) {
    return rawVal.length === 0 ? '—' : rawVal.map((item) => String(item)).join(', ');
  }
  if (typeof rawVal === 'string') {
    const trimmed = rawVal.trim();
    if (!trimmed || trimmed === '[]' || trimmed === '{}') {
      return '—';
    }
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.length === 0 ? '—' : parsed.map((item) => String(item)).join(', ');
        }
      } catch {
        // Fall through to raw string.
      }
    }
    return rawVal;
  }
  if (typeof rawVal === 'object') {
    return Object.keys(rawVal as Record<string, unknown>).length === 0 ? '—' : JSON.stringify(rawVal);
  }
  return String(rawVal);
}

function formatWorkState(value: string | null): string {
  if (!value) return 'Untracked';
  return WORK_STATE_LABELS[value] ?? value.replace(/_/g, ' ');
}

function formatEdgeType(value: string): string {
  return EDGE_TYPE_LABELS[value] ?? value.replace(/_/g, ' ');
}

function formatGroupLabel(groupId: string, rawLabel: string): string {
  if (WORK_STATE_LABELS[groupId]) return WORK_STATE_LABELS[groupId];
  if (ENTITY_TYPE_LABELS[groupId]) return `${ENTITY_TYPE_LABELS[groupId]}s`;
  return rawLabel;
}

function extractHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = value.match(/https?:\/\/[^\s<>"')\]]+/i);
  return match ? match[0] : null;
}

function isNavigableTarget(target: {
  entity_type: string;
  source_record_id?: string | null;
  owner_session_id?: string | null;
  canonical_key?: string | null;
  display_name: string;
}): boolean {
  if (target.entity_type === 'agent_task' && target.source_record_id) return true;
  if (target.entity_type === 'checklist_item' && target.owner_session_id) return true;
  if (target.entity_type === 'todo' && target.source_record_id) return true;
  if (target.entity_type === 'meeting' && target.source_record_id) return true;
  if (target.entity_type === 'conversation' && target.source_record_id) return true;
  if (target.entity_type === 'external_record' && (extractHttpUrl(target.canonical_key) || extractHttpUrl(target.display_name))) {
    return true;
  }
  return false;
}

function openTargetRecord(target: {
  entity_type: string;
  source_record_id?: string | null;
  owner_session_id?: string | null;
  canonical_key?: string | null;
  display_name: string;
}): boolean {
  if (target.entity_type === 'agent_task' && target.source_record_id) {
    openDetachedAgentTaskWindow(target.source_record_id);
    return true;
  }
  if (target.entity_type === 'checklist_item' && target.owner_session_id) {
    openDetachedAgentTaskWindow(target.owner_session_id);
    return true;
  }
  if (target.entity_type === 'todo' && target.source_record_id) {
    enqueueAgentTaskOriginNavigation({ originType: 'todo', originId: target.source_record_id });
    return true;
  }
  if (target.entity_type === 'meeting' && target.source_record_id) {
    openMeetingWorkspace(target.source_record_id);
    return true;
  }
  if (target.entity_type === 'conversation' && target.source_record_id) {
    openConversationThreadWindow(target.source_record_id);
    return true;
  }
  if (target.entity_type === 'external_record') {
    const url = extractHttpUrl(target.canonical_key) || extractHttpUrl(target.display_name);
    if (url) {
      openExternalUrl(url);
      return true;
    }
  }
  return false;
}

function dedupeLinks(links: GraphViewNodeLink[] | undefined): GraphViewNodeLink[] {
  if (!links || links.length === 0) return [];
  const seen = new Set<string>();
  const out: GraphViewNodeLink[] = [];
  for (const link of links) {
    const key = `${link.entity_id}:${link.edge_type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(link);
  }
  return out;
}

interface NodeLinksChipsProps {
  links: GraphViewNodeLink[];
  limit: number;
  expanded: boolean;
  onToggleExpand: () => void;
  onSelectLink: (link: GraphViewNodeLink) => void;
}

function NodeLinksChips({ links, limit, expanded, onToggleExpand, onSelectLink }: NodeLinksChipsProps) {
  if (links.length === 0) return null;
  const primary = links.slice(0, limit);
  const extra = links.slice(limit);

  const renderChip = (link: GraphViewNodeLink) => {
    const canOpen = isNavigableTarget(link);
    return (
      <button
        key={`${link.edge_id}:${link.entity_id}`}
        type="button"
        className={`graph-lens-link-chip${canOpen ? ' graph-lens-link-chip--openable' : ''}`}
        title={canOpen
          ? `${formatEdgeType(link.edge_type)}: ${link.display_name} (${formatEntityType(link.entity_type)}) — click to open`
          : `${formatEdgeType(link.edge_type)}: ${link.display_name} (${formatEntityType(link.entity_type)}) — click to filter linked items`}
        onClick={() => onSelectLink(link)}
      >
        <span className="graph-lens-link-chip__rel">{formatEdgeType(link.edge_type)}</span>
        <span className="graph-lens-link-chip__name">{link.display_name}</span>
      </button>
    );
  };

  return (
    <div className="graph-lens-links-wrap">
      <div className="graph-lens-links-row">
        {primary.map(renderChip)}
        {extra.length > 0 && (
          <button
            type="button"
            className="graph-lens-link-more"
            aria-expanded={expanded}
            onClick={onToggleExpand}
          >
            {expanded ? 'Show less' : `+${extra.length} more`}
          </button>
        )}
      </div>
      {extra.length > 0 && expanded && (
        <div className="graph-lens-links-row graph-lens-links-row--extra">
          {extra.map(renderChip)}
        </div>
      )}
    </div>
  );
}

const SAVE_VIEW_REFRESH_OPTIONS: readonly TokenizedSelectOption<'none' | 'local_derived'>[] = [
  { value: 'none', label: 'Live local query' },
  { value: 'local_derived', label: 'Local derived' },
];

export default function GraphLensTab() {
  const [savedViews, setSavedViews] = useState<SavedGraphView[]>([]);
  const [viewId, setViewId] = useState<string>(DEFAULT_VIEWS[0].id);
  const [layoutMode, setLayoutMode] = useState<'grouped_cards' | 'table' | 'constellation'>('grouped_cards');
  const [showSpec, setShowSpec] = useState<boolean>(false);
  const [savePopoverOpen, setSavePopoverOpen] = useState<boolean>(false);
  const [saveViewName, setSaveViewName] = useState<string>('');
  const [saveViewPinned, setSaveViewPinned] = useState<boolean>(true);
  const [saveViewRefreshKind, setSaveViewRefreshKind] = useState<'none' | 'local_derived'>('none');
  const [saveViewStaleHours, setSaveViewStaleHours] = useState<string>('24');
  const [saveViewBusy, setSaveViewBusy] = useState<boolean>(false);
  const [saveViewError, setSaveViewError] = useState<string | null>(null);
  const [schemaModalOpen, setSchemaModalOpen] = useState<boolean>(false);
  const [relinkProgress, setRelinkProgress] = useState<HistoricalRelinkProgress | null>(null);
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [selectedEntityType, setSelectedEntityType] = useState<string | null>(null);
  const [pageLimit, setPageLimit] = useState<number>(INITIAL_BATCH_LIMIT);
  const [result, setResult] = useState<GraphViewResult | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [hydrating, setHydrating] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [focusEntity, setFocusEntity] = useState<FocusedEntityFilter | null>(null);
  const [expandedLinksByNode, setExpandedLinksByNode] = useState<Record<string, boolean>>({});
  const [steeredSpecOverride, setSteeredSpecOverride] = useState<GraphViewSpec | null>(null);
  const [steeringSubmitting, setSteeringSubmitting] = useState<boolean>(false);
  const [steeringProgressLabel, setSteeringProgressLabel] = useState<string | null>(null);
  const [refreshingView, setRefreshingView] = useState<boolean>(false);
  const [steeringFeedback, setSteeringFeedback] = useState<SteeringFeedback | null>(null);
  const [recentSteeringTurns, setRecentSteeringTurns] = useState<Array<{ prompt: string; reply: string }>>([]);

  const surfaceInstanceIdRef = useRef<string>(
    `gl_${Math.random().toString(36).slice(2, 10)}`,
  );
  const pendingPromptRef = useRef<string>('');
  const activeSteeringTaskIdRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);
  const resultFingerprintRef = useRef<string | null>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hydratedLimitRef = useRef<number>(INITIAL_BATCH_LIMIT);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const saveViewAnchorRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (!trimmed) {
      setDebouncedSearch('');
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedSearch(trimmed);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadSavedViews = useCallback(async () => {
    const views = await listSavedGraphViews();
    setSavedViews((prev) => (JSON.stringify(prev) === JSON.stringify(views) ? prev : views));
  }, []);

  useEffect(() => {
    void loadSavedViews();
  }, [loadSavedViews]);

  const applySavedViewSelection = useCallback((savedId: string, viewsList: SavedGraphView[]) => {
    const found = viewsList.find((sv) => sv.id === savedId);
    if (!found) return false;
    setSteeredSpecOverride(null);
    setSteeringFeedback(null);
    setFocusEntity(null);
    setSelectedEntityType(null);
    setPageLimit(INITIAL_BATCH_LIMIT);
    setViewId(`saved:${found.id}`);
    if (found.spec.layout === 'table') {
      setLayoutMode('table');
    } else if (found.spec.layout === 'constellation_3d' || found.spec.layout === 'force_2d') {
      setLayoutMode('constellation');
    } else {
      setLayoutMode('grouped_cards');
    }
    return true;
  }, []);

  useEffect(() => {
    if (savedViews.length === 0) return;
    const pendingId = consumePendingGraphLensViewId();
    if (pendingId) {
      applySavedViewSelection(pendingId, savedViews);
    }
  }, [applySavedViewSelection, savedViews]);

  useEffect(() => {
    const handleOpenEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ savedViewId?: string }>).detail;
      const targetId = detail?.savedViewId?.trim();
      if (!targetId) return;
      if (!applySavedViewSelection(targetId, savedViews)) {
        void loadSavedViews().then(() => {
          // Next savedViews effect will pick up pendingId if still in sessionStorage
        });
      }
    };
    window.addEventListener(GRAPH_LENS_OPEN_VIEW_EVENT, handleOpenEvent);
    return () => window.removeEventListener(GRAPH_LENS_OPEN_VIEW_EVENT, handleOpenEvent);
  }, [applySavedViewSelection, loadSavedViews, savedViews]);

  const viewOptions = useMemo<LensViewOption[]>(() => {
    const custom = savedViews.map((sv) => ({
      id: `saved:${sv.id}`,
      label: sv.name,
      spec: { ...sv.spec, saved_view_id: sv.id },
    }));
    return [...DEFAULT_VIEWS, ...custom];
  }, [savedViews]);

  const activeView = viewOptions.find((v) => v.id === viewId) ?? DEFAULT_VIEWS[0];
  const activeSavedViewId = activeView.id.startsWith('saved:') ? activeView.id.slice('saved:'.length) : null;
  const activeSavedView = useMemo(
    () => (activeSavedViewId ? savedViews.find((sv) => sv.id === activeSavedViewId) ?? null : null),
    [activeSavedViewId, savedViews],
  );
  const baseSpec = steeredSpecOverride ?? activeView.spec;
  const availableEntityTypes = baseSpec.entity_types ?? [];
  const activeEntityType = selectedEntityType && availableEntityTypes.includes(selectedEntityType)
    ? selectedEntityType
    : null;

  const effectiveSpec = useMemo<GraphViewSpec>(
    () => ({
      ...baseSpec,
      ...(activeSavedViewId ? { saved_view_id: activeSavedViewId } : {}),
      layout: layoutMode === 'constellation' ? 'constellation_3d' : layoutMode,
      entity_types: activeEntityType ? [activeEntityType] : baseSpec.entity_types,
      ...(debouncedSearch ? { search_query: debouncedSearch } : {}),
      limit: pageLimit,
    }),
    [activeEntityType, activeSavedViewId, baseSpec, debouncedSearch, layoutMode, pageLimit],
  );
  const effectiveSpecRef = useRef<GraphViewSpec>(effectiveSpec);
  effectiveSpecRef.current = effectiveSpec;

  useEffect(() => {
    if (!relinkProgress?.active) return;
    const timer = setInterval(() => {
      void fetchHistoricalGraphRelinkProgress()
        .then((prog) => {
          setRelinkProgress(prog);
          if (!prog.active) {
            void loadView(effectiveSpecRef.current, { silent: true });
          }
        })
        .catch(() => {});
    }, 1800);
    return () => clearInterval(timer);
  }, [relinkProgress?.active]);

  const handleStartBackfillLinks = async () => {
    try {
      const resp = await startHistoricalGraphRelink(100);
      setRelinkProgress(resp.progress);
      // Deterministic backfill runs synchronously before the LLM pass starts, so refresh immediately to surface contacts, conversations, and reconciled anchors.
      void loadView(effectiveSpecRef.current, { silent: true });
    } catch {
      // ignore transient error
    }
  };

  const handleCancelBackfillLinks = async () => {
    try {
      const resp = await cancelHistoricalGraphRelink();
      setRelinkProgress(resp.progress);
    } catch {
      // ignore transient error
    }
  };

  const loadView = useCallback(async (spec: GraphViewSpec, options: { silent?: boolean; progressive?: boolean } = {}) => {
    const seq = ++requestSeqRef.current;
    if (!options.silent) {
      setLoading(true);
      setHydrating(false);
      setError(null);
    }
    try {
      const next = await queryGraphView(spec);
      if (requestSeqRef.current !== seq) return;
      hydratedLimitRef.current = spec.limit ?? INITIAL_BATCH_LIMIT;
      const nextFingerprint = computeGraphViewResultFingerprint(next);
      if (!options.silent || nextFingerprint !== resultFingerprintRef.current) {
        resultFingerprintRef.current = nextFingerprint;
        setResult(next);
      }
      setError(null);
      if (!options.silent) {
        setLoading(false);
      }

      // After painting the fast initial above-the-fold batch, hydrate up to BATCH_STEP in the background without blanking or dimming the visible cards.
      if (
        options.progressive
        && (spec.limit ?? INITIAL_BATCH_LIMIT) === INITIAL_BATCH_LIMIT
        && next.stats.has_more
      ) {
        setHydrating(true);
        try {
          const hydrated = await queryGraphView({ ...spec, limit: BATCH_STEP });
          if (requestSeqRef.current !== seq) return;
          hydratedLimitRef.current = BATCH_STEP;
          const hydratedFingerprint = computeGraphViewResultFingerprint(hydrated);
          if (hydratedFingerprint !== resultFingerprintRef.current) {
            resultFingerprintRef.current = hydratedFingerprint;
            setResult(hydrated);
          }
        } catch {
          // Keep the already-rendered initial batch intact if background hydration fails.
        } finally {
          if (requestSeqRef.current === seq) {
            setHydrating(false);
          }
        }
      }
    } catch (err: unknown) {
      if (requestSeqRef.current !== seq) return;
      if (!options.silent) {
        setError(err instanceof Error ? err.message : 'Failed to load work map.');
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadView(effectiveSpec, { progressive: pageLimit === INITIAL_BATCH_LIMIT });
  }, [effectiveSpec, loadView, pageLimit]);

  const scheduleSilentRefresh = useCallback(() => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      const spec = effectiveSpecRef.current;
      const targetLimit = Math.max(spec.limit ?? INITIAL_BATCH_LIMIT, hydratedLimitRef.current);
      void loadView({ ...spec, limit: targetLimit }, { silent: true });
      void loadSavedViews();
    }, LIVE_REFRESH_DEBOUNCE_MS);
  }, [loadSavedViews, loadView]);

  // Keep Work Map counts and links fresh in real time whenever tasks, checklists, to-dos, meetings, or graph edges change.
  useEffect(() => {
    const unsubscribeEvents = typeof basilBoardWebSocket?.subscribe === 'function'
      ? basilBoardWebSocket.subscribe((event) => {
          const payload = event as unknown as Record<string, unknown>;
          const eventType = typeof payload?.event_type === 'string'
            ? payload.event_type
            : (typeof payload?.type === 'string' ? payload.type : '');
          if (eventType === 'graph_view_steered') {
            const targetSurface = typeof payload?.surface_instance_id === 'string' ? payload.surface_instance_id : '';
            if (!targetSurface || targetSurface === surfaceInstanceIdRef.current) {
              const steeredSpec = payload?.spec as GraphViewSpec | undefined;
              const steeredResult = payload?.result as GraphViewResult | undefined;
              const rawReply =
                (typeof payload?.summary === 'string' && payload.summary.trim())
                || (typeof payload?.reply === 'string' && payload.reply.trim())
                || '';
              const replyText = rawReply || 'Updated the view.';
              if (steeredSpec) {
                setSteeredSpecOverride(steeredSpec);
                // Keep the user on their current tab/layout unless the steering call explicitly asked to switch layouts.
                if (payload?.layout_explicitly_set === true) {
                  if (steeredSpec.layout === 'table') {
                    setLayoutMode('table');
                  } else if (steeredSpec.layout === 'constellation_3d' || steeredSpec.layout === 'force_2d') {
                    setLayoutMode('constellation');
                  } else if (steeredSpec.layout === 'grouped_cards') {
                    setLayoutMode('grouped_cards');
                  }
                }
              }
              if (steeredResult) {
                resultFingerprintRef.current = computeGraphViewResultFingerprint(steeredResult);
                setResult(steeredResult);
                setLoading(false);
              }
              setSteeringSubmitting(false);
              setSteeringProgressLabel(null);
              setSteeringFeedback({
                summary: replyText,
                agentTaskId: null,
                isSteeredOverride: true,
              });
              const promptText = pendingPromptRef.current;
              if (promptText) {
                setRecentSteeringTurns((prev) => [...prev.slice(-3), { prompt: promptText, reply: replyText }]);
                pendingPromptRef.current = '';
              }
              activeSteeringTaskIdRef.current = null;
            }
            return;
          }
          if (
            activeSteeringTaskIdRef.current
            && (
              payload?.agent_task_id === activeSteeringTaskIdRef.current
              || payload?.root_task_id === activeSteeringTaskIdRef.current
            )
          ) {
            if (eventType === 'agent_task_result') {
              const isHiddenSurfaceSteering = payload?.session_type === 'surface_steering';
              setSteeringSubmitting(false);
              setSteeringProgressLabel(null);
              const resultMsg = typeof payload?.message === 'string'
                ? payload.message
                : (typeof payload?.result === 'string' ? payload.result : 'Finished.');
              setSteeringFeedback((prev) =>
                prev?.isSteeredOverride
                  ? prev
                  : {
                      summary: resultMsg.slice(0, 220),
                      agentTaskId: isHiddenSurfaceSteering ? null : activeSteeringTaskIdRef.current,
                      isSteeredOverride: false,
                    },
              );
              activeSteeringTaskIdRef.current = null;
              return;
            }
            const nextStep =
              (typeof payload?.summary === 'string' && payload.summary.trim())
              || (typeof payload?.step === 'string' && payload.step.trim())
              || (typeof payload?.title === 'string' && payload.title.trim())
              || (typeof payload?.tool_name === 'string' && payload.tool_name.trim() ? `Using ${payload.tool_name.trim()}` : '')
              || (typeof payload?.details === 'string' && payload.details.trim())
              || (eventType === 'agent_task_streaming' ? 'Drafting update' : '');
            if (nextStep) {
              const concise = nextStep.length > 84 ? `${nextStep.slice(0, 81)}...` : nextStep;
              setSteeringProgressLabel(concise);
              setSteeringFeedback((prev) => ({
                summary: concise,
                agentTaskId: prev?.agentTaskId ?? null,
                isSteeredOverride: prev?.isSteeredOverride ?? false,
              }));
            }
            if (payload?.session_type === 'surface_steering') {
              return;
            }
          }
          if (payload?.session_type === 'surface_steering') {
            return;
          }
          if (
            (
              LIVE_REFRESH_EVENT_TYPES.has(eventType)
              || typeof payload?.agent_task_id === 'string'
              || typeof payload?.todo_id === 'string'
              || typeof payload?.entity_id === 'string'
            )
            && isEventRelevantToSpec(eventType, payload, effectiveSpecRef.current)
          ) {
            scheduleSilentRefresh();
          }
        })
      : () => undefined;

    const unsubscribeConnect = typeof basilBoardWebSocket?.onConnect === 'function'
      ? basilBoardWebSocket.onConnect(() => {
          scheduleSilentRefresh();
        })
      : () => undefined;

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      scheduleSilentRefresh();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      unsubscribeEvents();
      unsubscribeConnect();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
  }, [scheduleSilentRefresh]);

  const handleSelectLink = useCallback((link: GraphViewNodeLink) => {
    if (openTargetRecord(link)) return;
    setFocusEntity((current) =>
      current?.id === link.entity_id
        ? null
        : { id: link.entity_id, displayName: link.display_name, entityType: link.entity_type },
    );
  }, []);

  const handleOpenNode = useCallback((node: GraphViewNode) => {
    if (node.entity_type === 'external_record' && node.open_url) {
      openExternalUrl(node.open_url);
      return;
    }
    openTargetRecord(node);
  }, []);

  const handleSubmitSteeringPrompt = useCallback(async (prompt: string) => {
    setSteeringSubmitting(true);
    setSteeringProgressLabel('Analyzing request...');
    pendingPromptRef.current = prompt;
    setSteeringFeedback({
      summary: 'Analyzing request...',
      agentTaskId: null,
      isSteeredOverride: Boolean(steeredSpecOverride),
    });
    try {
      const resp = await submitGraphLensAgentPrompt({
        prompt,
        surfaceInstanceId: surfaceInstanceIdRef.current,
        savedViewId: activeSavedViewId,
        currentSpec: effectiveSpecRef.current,
        recentTurns: recentSteeringTurns,
      });
      if (resp.agent_task_id) {
        activeSteeringTaskIdRef.current = resp.agent_task_id;
      }
      if (!resp.success) {
        setSteeringSubmitting(false);
        setSteeringFeedback({
          summary: resp.message || 'Could not process request.',
          agentTaskId: resp.agent_task_id ?? null,
          isSteeredOverride: Boolean(steeredSpecOverride),
        });
      }
    } catch (err: unknown) {
      setSteeringSubmitting(false);
      setSteeringFeedback({
        summary: err instanceof Error ? err.message : 'Failed to ask Basil.',
        agentTaskId: null,
        isSteeredOverride: Boolean(steeredSpecOverride),
      });
    }
  }, [activeSavedViewId, recentSteeringTurns, steeredSpecOverride]);

  const handleTriggerRefresh = useCallback(async () => {
    if (!activeSavedViewId || refreshingView) return;
    setRefreshingView(true);
    try {
      const resp = await refreshSavedGraphView(activeSavedViewId);
      setSteeringFeedback({
        summary: resp.message || 'Refresh started.',
        agentTaskId: resp.agent_task_id ?? null,
        isSteeredOverride: Boolean(steeredSpecOverride),
      });
    } catch (err: unknown) {
      setSteeringFeedback({
        summary: err instanceof Error ? err.message : 'Could not start refresh.',
        agentTaskId: null,
        isSteeredOverride: Boolean(steeredSpecOverride),
      });
    } finally {
      setRefreshingView(false);
    }
  }, [activeSavedViewId, refreshingView, steeredSpecOverride]);

  const handleUndoSteering = useCallback(() => {
    setSteeredSpecOverride(null);
    setSteeringFeedback(null);
  }, []);

  const handleSaveSteeredView = useCallback(async (name: string) => {
    const specToSave: GraphViewSpec = {
      ...effectiveSpecRef.current,
      title: name,
    };
    const saved = await saveGraphView({
      name,
      spec: specToSave,
      pinned: true,
    });
    await loadSavedViews();
    setSteeredSpecOverride(null);
    setViewId(`saved:${saved.id}`);
    setSteeringFeedback({
      summary: `Saved "${saved.name}" to Work Map views.`,
      agentTaskId: null,
      isSteeredOverride: false,
    });
  }, [loadSavedViews]);

  const handleOpenSavePopover = useCallback(() => {
    if (savePopoverOpen) {
      setSavePopoverOpen(false);
      return;
    }
    const defaultTitle =
      (activeSavedView?.name || effectiveSpecRef.current.title || activeView.label || 'Custom view').trim();
    setSaveViewName(defaultTitle);
    setSaveViewPinned(activeSavedView?.pinned ?? true);
    const rk = activeSavedView?.refresh_kind;
    setSaveViewRefreshKind(rk === 'local_derived' ? 'local_derived' : 'none');
    setSaveViewStaleHours(String(activeSavedView?.stale_after_hours ?? 24));
    setSaveViewError(null);
    setSavePopoverOpen(true);
  }, [activeSavedView, activeView.label, savePopoverOpen]);

  const handleManualSaveView = useCallback(async (mode: 'new' | 'update') => {
    const cleanName = saveViewName.trim();
    if (!cleanName) {
      setSaveViewError('Enter a name for this view.');
      return;
    }
    const parsedHours = Number.parseInt(saveViewStaleHours, 10);
    const staleAfterHours = Number.isFinite(parsedHours) && parsedHours > 0 ? Math.min(parsedHours, 720) : 24;
    setSaveViewBusy(true);
    setSaveViewError(null);
    try {
      const specToSave: GraphViewSpec = {
        ...effectiveSpecRef.current,
        title: cleanName,
      };
      delete specToSave.saved_view_id;
      const saved = await saveGraphView({
        ...(mode === 'update' && activeSavedViewId ? { view_id: activeSavedViewId } : {}),
        name: cleanName,
        spec: specToSave,
        pinned: saveViewPinned,
        refresh_kind: saveViewRefreshKind,
        stale_after_hours: staleAfterHours,
      });
      await loadSavedViews();
      setSteeredSpecOverride(null);
      setViewId(`saved:${saved.id}`);
      setSavePopoverOpen(false);
      setSteeringFeedback({
        summary: mode === 'update'
          ? `Updated saved view "${saved.name}".`
          : `Saved "${saved.name}" to Work Map views.`,
        agentTaskId: null,
        isSteeredOverride: false,
      });
    } catch (err: unknown) {
      setSaveViewError(err instanceof Error ? err.message : 'Could not save view.');
    } finally {
      setSaveViewBusy(false);
    }
  }, [activeSavedViewId, loadSavedViews, saveViewName, saveViewPinned, saveViewRefreshKind, saveViewStaleHours]);

  const handleDeleteCurrentSavedView = useCallback(async () => {
    if (!activeSavedViewId || !activeSavedView) return;
    setSaveViewBusy(true);
    setSaveViewError(null);
    try {
      await deleteSavedGraphView(activeSavedViewId);
      const removedName = activeSavedView.name;
      await loadSavedViews();
      setSteeredSpecOverride(null);
      setViewId(DEFAULT_VIEWS[0].id);
      setSavePopoverOpen(false);
      setSteeringFeedback({
        summary: `Deleted saved view "${removedName}".`,
        agentTaskId: null,
        isSteeredOverride: false,
      });
    } catch (err: unknown) {
      setSaveViewError(err instanceof Error ? err.message : 'Could not delete view.');
    } finally {
      setSaveViewBusy(false);
    }
  }, [activeSavedView, activeSavedViewId, loadSavedViews]);

  const handleOpenAgentTaskFromBar = useCallback((agentTaskId: string) => {
    openDetachedAgentTaskWindow(agentTaskId);
  }, []);

  const toggleNodeLinksExpanded = useCallback((nodeId: string) => {
    setExpandedLinksByNode((prev) => ({ ...prev, [nodeId]: !prev[nodeId] }));
  }, []);

  const visibleNodes = useMemo(() => {
    const all = result?.nodes ?? [];
    if (!focusEntity) return all;
    return all.filter(
      (node) =>
        node.id === focusEntity.id
        || (node.links ?? []).some((link) => link.entity_id === focusEntity.id),
    );
  }, [focusEntity, result]);

  const nodeById = useMemo(() => new Map(visibleNodes.map((n) => [n.id, n])), [visibleNodes]);

  const visibleGroups = useMemo(() => {
    const groups = result?.groups ?? [];
    if (!focusEntity) return groups;
    return groups
      .map((grp) => ({
        ...grp,
        node_ids: grp.node_ids.filter((id) => nodeById.has(id)),
      }))
      .filter((grp) => grp.node_ids.length > 0);
  }, [focusEntity, nodeById, result]);

  const dynamicTableColumns = useMemo(() => {
    const activeTypes = new Set(visibleNodes.map((n) => n.entity_type));
    const attrDefs = (result?.attribute_definitions ?? []).filter((def) => {
      if (def.is_builtin) return false;
      if (!def.entity_type) return true;
      return activeTypes.has(def.entity_type);
    });
    const attrByKey = new Map<string, AttributeDefinitionItem>();
    for (const def of attrDefs) {
      if (!attrByKey.has(def.key)) {
        attrByKey.set(def.key, def);
      }
    }
    const specColumns = result?.spec.columns ?? [];
    const selectedAttrCols: Array<{ key: string; label: string }> = [];
    const selectedLinkTypeCols: string[] = [];

    if (specColumns.length > 0) {
      for (const col of specColumns) {
        if (col.startsWith('links:')) {
          const targetType = col.slice('links:'.length).trim();
          if (targetType && selectedLinkTypeCols.length < 2) {
            selectedLinkTypeCols.push(targetType);
          }
        } else if (attrByKey.has(col)) {
          const def = attrByKey.get(col)!;
          selectedAttrCols.push({ key: def.key, label: def.label || def.key });
        } else {
          selectedAttrCols.push({ key: col, label: col.replace(/_/g, ' ') });
        }
      }
    } else {
      for (const def of Array.from(attrByKey.values()).slice(0, 4)) {
        selectedAttrCols.push({ key: def.key, label: def.label || def.key });
      }
    }

    return {
      attrCols: selectedAttrCols.slice(0, 5),
      linkTypeCols: selectedLinkTypeCols.slice(0, 2),
      hasExternalNodes: visibleNodes.some((n) => n.entity_type === 'external_record' || Boolean(n.last_synced_at)),
    };
  }, [result?.attribute_definitions, result?.spec.columns, visibleNodes]);
  const loadedCount = result?.stats.node_count ?? 0;
  const totalMatching = result?.stats.total_matching_count;
  const hasMore = Boolean(result?.stats.has_more) && loadedCount < MAX_PAGE_LIMIT;
  const itemsLabel = result
    ? totalMatching && totalMatching > loadedCount
      ? `Items: ${loadedCount} of ${totalMatching}`
      : `Items: ${loadedCount}`
    : '';

  return (
    <div className="graph-lens-root" aria-label="Work Map">
      <header className="graph-lens-header">
        <div className="graph-lens-toolbar">
          <div className="graph-lens-presets" role="group" aria-label="Work Map views">
            {viewOptions.map((view) => (
              <button
                key={view.id}
                type="button"
                className={`graph-lens-btn${view.id === activeView.id ? ' graph-lens-btn--active' : ''}`}
                aria-pressed={view.id === activeView.id}
                onClick={() => {
                  setSteeredSpecOverride(null);
                  setSteeringFeedback(null);
                  setFocusEntity(null);
                  setSelectedEntityType(null);
                  setPageLimit(INITIAL_BATCH_LIMIT);
                  setViewId(view.id);
                  if (bodyRef.current) bodyRef.current.scrollTop = 0;
                }}
              >
                {view.label}
              </button>
            ))}
          </div>
          <div className="graph-lens-controls" role="group" aria-label="Display options">
            <div className="graph-lens-segmented" role="group" aria-label="Layout mode">
              <button
                type="button"
                className={`graph-lens-seg-btn${layoutMode === 'grouped_cards' ? ' graph-lens-seg-btn--active' : ''}`}
                aria-pressed={layoutMode === 'grouped_cards'}
                onClick={() => setLayoutMode('grouped_cards')}
              >
                Grouped Cards
              </button>
              <button
                type="button"
                className={`graph-lens-seg-btn${layoutMode === 'table' ? ' graph-lens-seg-btn--active' : ''}`}
                aria-pressed={layoutMode === 'table'}
                onClick={() => setLayoutMode('table')}
              >
                Table
              </button>
              <button
                type="button"
                className={`graph-lens-seg-btn${layoutMode === 'constellation' ? ' graph-lens-seg-btn--active' : ''}`}
                aria-pressed={layoutMode === 'constellation'}
                onClick={() => setLayoutMode('constellation')}
              >
                Constellation
              </button>
            </div>
            <div className="graph-lens-utility-controls">
              <button
                ref={saveViewAnchorRef}
                type="button"
                className={`graph-lens-btn graph-lens-btn--quiet${savePopoverOpen ? ' graph-lens-btn--active' : ''}`}
                aria-expanded={savePopoverOpen}
                aria-haspopup="dialog"
                onClick={handleOpenSavePopover}
                title={activeSavedView ? `Manage or update "${activeSavedView.name}"` : 'Save the current Work Map view'}
              >
                Save view
              </button>
              <button
                type="button"
                className={`graph-lens-btn graph-lens-btn--quiet${schemaModalOpen ? ' graph-lens-btn--active' : ''}`}
                aria-haspopup="dialog"
                onClick={() => setSchemaModalOpen(true)}
                title="Manage custom entity types, fields, and scoped local sweeps"
              >
                Types &amp; Fields
              </button>
              {relinkProgress?.active ? (
                <button
                  type="button"
                  className="graph-lens-btn graph-lens-btn--subtle graph-lens-btn--active"
                  onClick={() => void handleCancelBackfillLinks()}
                  title="Cancel historical Zettel graph link backfill"
                >
                  Linking {relinkProgress.processed}/{relinkProgress.total} (Cancel)
                </button>
              ) : (
                <button
                  type="button"
                  className="graph-lens-btn graph-lens-btn--quiet"
                  onClick={() => void handleStartBackfillLinks()}
                  title="Run Zettel graph linking on past finalized history entries"
                >
                  Backfill links
                </button>
              )}
              <button
                type="button"
                className={`graph-lens-btn graph-lens-btn--quiet${showSpec ? ' graph-lens-btn--active' : ''}`}
                aria-expanded={showSpec}
                onClick={() => setShowSpec((v) => !v)}
              >
                {showSpec ? 'Hide Spec JSON' : 'Inspect Spec JSON'}
              </button>
            </div>
          </div>
        </div>

        <div className="graph-lens-filter-bar" role="search" aria-label="Filter Work Map">
          <div className="graph-lens-search-wrap">
            <input
              type="search"
              className="graph-lens-search-input"
              aria-label="Search Work Map"
              placeholder="Search tasks, checklists, to-dos, meetings..."
              value={searchInput}
              onChange={(event) => {
                setPageLimit(INITIAL_BATCH_LIMIT);
                setSearchInput(event.target.value);
              }}
            />
            {searchInput && (
              <button
                type="button"
                className="graph-lens-search-clear"
                aria-label="Clear search"
                onClick={() => {
                  setSearchInput('');
                  setDebouncedSearch('');
                }}
              >
                ×
              </button>
            )}
          </div>
          {availableEntityTypes.length > 1 && (
            <div className="graph-lens-type-filters" role="group" aria-label="Filter by item type">
              <button
                type="button"
                className={`graph-lens-btn graph-lens-btn--subtle${!activeEntityType ? ' graph-lens-btn--active' : ''}`}
                aria-pressed={!activeEntityType}
                onClick={() => {
                  setSelectedEntityType(null);
                  setPageLimit(INITIAL_BATCH_LIMIT);
                }}
              >
                All types
              </button>
              {availableEntityTypes.map((entityType) => (
                <button
                  key={entityType}
                  type="button"
                  className={`graph-lens-btn graph-lens-btn--subtle${activeEntityType === entityType ? ' graph-lens-btn--active' : ''}`}
                  aria-pressed={activeEntityType === entityType}
                  onClick={() => {
                    setSelectedEntityType((current) => (current === entityType ? null : entityType));
                    setPageLimit(INITIAL_BATCH_LIMIT);
                  }}
                >
                  {formatGroupLabel(entityType, entityType)}
                </button>
              ))}
            </div>
          )}

          {(result || loading || hydrating || focusEntity) && (
            <div className="graph-lens-stats" aria-label="Summary metrics">
              {result && (
                <>
                  <span className="graph-lens-meta-item">{itemsLabel}</span>
                  {layoutMode === 'constellation' && hasMore && (
                    <button
                      type="button"
                      className="graph-lens-btn graph-lens-btn--subtle"
                      disabled={loading || hydrating}
                      onClick={() =>
                        setPageLimit((current) =>
                          Math.min(MAX_PAGE_LIMIT, Math.max(current, BATCH_STEP) + BATCH_STEP),
                        )
                      }
                    >
                      {loading || hydrating ? 'Loading...' : 'Show more'}
                    </button>
                  )}
                  <span className="graph-lens-meta-sep" aria-hidden="true">·</span>
                  <span className="graph-lens-meta-item">Links: {result.stats.edge_count}</span>
                  <span className="graph-lens-meta-sep" aria-hidden="true">·</span>
                  <span className="graph-lens-meta-item">Groups: {result.stats.group_count}</span>
                  {result.stats.waiting_on_user_count > 0 && (
                    <span className="graph-lens-stat-pill graph-lens-stat-pill--attention">
                      Waiting on you: {result.stats.waiting_on_user_count}
                    </span>
                  )}
                </>
              )}
              {(loading || hydrating) && (
                <span className="graph-lens-stat-pill graph-lens-stat-pill--loading" role="status" aria-live="polite">
                  <span className="graph-lens-loading-dot" aria-hidden="true" />
                  {loading ? 'Loading...' : 'Loading more...'}
                </span>
              )}
              {focusEntity && (
                <span className="graph-lens-stat-pill graph-lens-stat-pill--filter">
                  Linked to: {focusEntity.displayName}
                  <button
                    type="button"
                    className="graph-lens-filter-clear"
                    aria-label="Clear link filter"
                    onClick={() => setFocusEntity(null)}
                  >
                    Clear
                  </button>
                </span>
              )}
            </div>
          )}
        </div>
      </header>

      <div
        ref={bodyRef}
        className={`graph-lens-body${layoutMode === 'constellation' ? ' graph-lens-body--constellation' : ''}${loading && result ? ' graph-lens-body--loading' : ''}`}
      >
        {result && result.coverage_warnings.length > 0 && (
          <div className="graph-lens-warning-box" role="status">
            <strong className="graph-lens-warning-title">Coverage notices</strong>
            <ul className="graph-lens-warning-list">
              {result.coverage_warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </div>
        )}

        <CollapsibleRegion expanded={showSpec && Boolean(result)} className="graph-lens-spec-region">
          {result && (
            <pre className="graph-lens-spec-preview">{JSON.stringify(result.spec, null, 2)}</pre>
          )}
        </CollapsibleRegion>

        {loading && !result && (
          <div className="graph-lens-skeleton-grid" role="status" aria-label="Loading work map">
            {[0, 1, 2].map((idx) => (
              <div key={idx} className="graph-lens-skeleton-card">
                <div className="graph-lens-skeleton-line graph-lens-skeleton-line--title" />
                <div className="graph-lens-skeleton-line" />
                <div className="graph-lens-skeleton-line graph-lens-skeleton-line--short" />
              </div>
            ))}
          </div>
        )}
        {error && (
          <div className="graph-lens-error-row" role="alert">
            <p className="graph-lens-error">{error}</p>
            <button
              type="button"
              className="graph-lens-btn"
              onClick={() => void loadView(effectiveSpec, { progressive: pageLimit === INITIAL_BATCH_LIMIT })}
            >
              Retry
            </button>
          </div>
        )}

        {!loading && !error && result && visibleNodes.length === 0 && (
          <p className="graph-lens-status">No matching items for this view.</p>
        )}

        {result && visibleNodes.length > 0 && layoutMode === 'constellation' && (
          <ConstellationView
            result={{ ...result, nodes: visibleNodes }}
            navigation={{
              openTask: (rootTaskId) => openDetachedAgentTaskWindow(rootTaskId),
              openTodo: (todoId) => enqueueAgentTaskOriginNavigation({ originType: 'todo', originId: todoId }),
              openMeeting: (meetingId) => openMeetingWorkspace(meetingId),
              openConversation: (conversationId) => openConversationThreadWindow(conversationId),
              openExternalUrl: (url) => openExternalUrl(url),
            }}
            onGraphChanged={() => {
              void loadView(effectiveSpecRef.current, { silent: true });
            }}
          />
        )}

      {result && visibleNodes.length > 0 && layoutMode === 'grouped_cards' && (
        <div className="graph-lens-groups">
          {visibleGroups.map((grp) => (
            <section key={grp.group_id} className="graph-lens-group-card">
              <header className="graph-lens-group-header">
                <h3 className="graph-lens-group-title">{formatGroupLabel(grp.group_id, grp.label)}</h3>
                <span className="graph-lens-group-count">
                  {grp.open_count} open{grp.done_count > 0 ? ` · ${grp.done_count} done` : ''}
                </span>
              </header>
              <ul className="graph-lens-node-list">
                {grp.node_ids.map((nid) => {
                  const node = nodeById.get(nid);
                  if (!node) return null;
                  const links = dedupeLinks(node.links);
                  const canOpenNode = isNavigableTarget(node);
                  return (
                    <li key={nid} className="graph-lens-node-item">
                      {canOpenNode ? (
                        <button
                          type="button"
                          className="graph-lens-node-title-btn"
                          onClick={() => handleOpenNode(node)}
                        >
                          {node.display_name}
                        </button>
                      ) : (
                        <span className="graph-lens-node-title">{node.display_name}</span>
                      )}
                      <span
                        className="graph-lens-node-meta"
                        title={node.entity_type === 'checklist_item' && node.owner_task_title ? `Task: ${node.owner_task_title}` : undefined}
                      >
                        {formatEntityType(node.entity_type)} &middot; {formatWorkState(node.work_state)}
                        {node.entity_type === 'checklist_item' && node.owner_task_title ? ` · Task: ${node.owner_task_title}` : ''}
                        {node.waiting_on_user ? ' · waiting on you' : ''}
                        {node.degree > 0 ? ` · ${node.degree} ${node.degree === 1 ? 'link' : 'links'}` : ''}
                      </span>
                      <NodeLinksChips
                        links={links}
                        limit={INLINE_LINK_LIMIT_CARD}
                        expanded={Boolean(expandedLinksByNode[node.id])}
                        onToggleExpand={() => toggleNodeLinksExpanded(node.id)}
                        onSelectLink={handleSelectLink}
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}

      {result && visibleNodes.length > 0 && layoutMode === 'table' && (
        <div className="graph-lens-table-wrap">
          <table className="graph-lens-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Type</th>
                {dynamicTableColumns.attrCols.map((col) => (
                  <th key={`attr-${col.key}`}>{col.label}</th>
                ))}
                {dynamicTableColumns.linkTypeCols.map((relType) => (
                  <th key={`rel-${relType}`}>{formatEntityType(relType)}</th>
                ))}
                <th>State</th>
                {dynamicTableColumns.attrCols.length === 0 && <th>Waiting</th>}
                <th>Links</th>
                {dynamicTableColumns.hasExternalNodes && <th>Synced</th>}
                <th>Due</th>
              </tr>
            </thead>
            <tbody>
              {visibleNodes.map((node) => {
                const links = dedupeLinks(node.links);
                const canOpenNode = isNavigableTarget(node) || Boolean(node.entity_type === 'external_record' && node.open_url);
                const reservedTypes = new Set(dynamicTableColumns.linkTypeCols);
                const remainingLinks = reservedTypes.size > 0
                  ? links.filter((lnk) => !reservedTypes.has(lnk.entity_type))
                  : links;
                return (
                  <tr key={node.id}>
                    <td>
                      {canOpenNode ? (
                        <button
                          type="button"
                          className="graph-lens-node-title-btn"
                          onClick={() => handleOpenNode(node)}
                        >
                          {node.display_name}
                        </button>
                      ) : (
                        node.display_name
                      )}
                      {node.entity_type === 'checklist_item' && node.owner_task_title && (
                        <span className="graph-lens-node-meta">Task: {node.owner_task_title}</span>
                      )}
                    </td>
                    <td>{formatEntityType(node.entity_type)}</td>
                    {dynamicTableColumns.attrCols.map((col) => {
                      const displayVal = formatAttributeCellValue(node.attributes?.[col.key]);
                      return <td key={`${node.id}-attr-${col.key}`}>{displayVal}</td>;
                    })}
                    {dynamicTableColumns.linkTypeCols.map((relType) => {
                      const matchedLinks = links.filter((lnk) => lnk.entity_type === relType);
                      return (
                        <td key={`${node.id}-rel-${relType}`}>
                          {matchedLinks.length > 0 ? (
                            <NodeLinksChips
                              links={matchedLinks}
                              limit={2}
                              expanded={Boolean(expandedLinksByNode[`${node.id}:${relType}`])}
                              onToggleExpand={() => toggleNodeLinksExpanded(`${node.id}:${relType}`)}
                              onSelectLink={handleSelectLink}
                            />
                          ) : (
                            <span className="graph-lens-muted-count">—</span>
                          )}
                        </td>
                      );
                    })}
                    <td>{formatWorkState(node.work_state)}</td>
                    {dynamicTableColumns.attrCols.length === 0 && (
                      <td>{node.waiting_on_user ? 'Yes' : 'No'}</td>
                    )}
                    <td>
                      {remainingLinks.length > 0 ? (
                        <NodeLinksChips
                          links={remainingLinks}
                          limit={INLINE_LINK_LIMIT_TABLE}
                          expanded={Boolean(expandedLinksByNode[node.id])}
                          onToggleExpand={() => toggleNodeLinksExpanded(node.id)}
                          onSelectLink={handleSelectLink}
                        />
                      ) : (
                        <span className="graph-lens-muted-count">{node.degree}</span>
                      )}
                    </td>
                    {dynamicTableColumns.hasExternalNodes && (
                      <td>
                        {node.last_synced_at ? (
                          <span className="graph-lens-stat-pill">
                            {node.last_synced_at.slice(0, 16).replace('T', ' ')}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                    )}
                    <td>{node.due_at ?? '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {layoutMode !== 'constellation' && result && hasMore && (
        <div className="graph-lens-pagination">
          <button
            type="button"
            className="graph-lens-btn"
            disabled={loading || hydrating}
            onClick={() =>
              setPageLimit((current) =>
                Math.min(MAX_PAGE_LIMIT, Math.max(current, BATCH_STEP) + BATCH_STEP),
              )
            }
          >
            {loading || hydrating ? 'Loading...' : `Show more (${loadedCount} of ${totalMatching})`}
          </button>
        </div>
      )}
      </div>

      <footer className="graph-lens-footer">
        <GraphLensSteeringBar
          savedViewId={activeSavedViewId}
          freshness={result?.freshness ?? null}
          submitting={steeringSubmitting}
          progressLabel={steeringProgressLabel}
          refreshing={refreshingView}
          feedback={steeringFeedback}
          onSubmitPrompt={(prompt) => void handleSubmitSteeringPrompt(prompt)}
          onTriggerRefresh={() => void handleTriggerRefresh()}
          onUndoSteering={handleUndoSteering}
          onSaveSteeredView={handleSaveSteeredView}
          onOpenAgentTask={handleOpenAgentTaskFromBar}
        />
      </footer>

      <AnchoredPopoverModal
        isOpen={savePopoverOpen}
        anchorRef={saveViewAnchorRef}
        title={activeSavedView ? 'Manage saved view' : 'Save current view'}
        subtitle="Store filters, layout, and rendering rules as a reusable Work Map view."
        preferredPlacement="below"
        width={360}
        onClose={() => setSavePopoverOpen(false)}
        footer={
          <div className="graph-lens-save-popover__footer">
            {activeSavedView ? (
              <button
                type="button"
                className="graph-lens-btn graph-lens-btn--danger"
                disabled={saveViewBusy}
                onClick={() => void handleDeleteCurrentSavedView()}
              >
                Delete view
              </button>
            ) : <span />}
            <div className="graph-lens-save-popover__footer-right">
              {activeSavedView && (
                <button
                  type="button"
                  className="graph-lens-btn"
                  disabled={saveViewBusy}
                  onClick={() => void handleManualSaveView('new')}
                >
                  Save as new
                </button>
              )}
              <button
                type="button"
                className="graph-lens-btn graph-lens-btn--active"
                disabled={saveViewBusy}
                onClick={() => void handleManualSaveView(activeSavedView ? 'update' : 'new')}
              >
                {saveViewBusy ? 'Saving...' : activeSavedView ? 'Update view' : 'Save view'}
              </button>
            </div>
          </div>
        }
      >
        <div className="graph-lens-save-popover__form">
          <label className="graph-lens-save-popover__field">
            <span className="graph-lens-save-popover__label">View name</span>
            <input
              type="text"
              className="graph-lens-steer-input"
              value={saveViewName}
              onChange={(event) => setSaveViewName(event.target.value)}
              placeholder="e.g. Cloud First Deliverables"
              autoFocus
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !saveViewBusy) {
                  event.preventDefault();
                  void handleManualSaveView(activeSavedView ? 'update' : 'new');
                }
              }}
            />
          </label>

          <div className="graph-lens-save-popover__row">
            <Switch
              id="graph-lens-save-pinned"
              checked={saveViewPinned}
              onChange={setSaveViewPinned}
              label="Pinned in Work Map bar"
              disabled={saveViewBusy}
            />
          </div>

          <div className="graph-lens-save-popover__field">
            <span className="graph-lens-save-popover__label">Refresh mode</span>
            <TokenizedSelect
              value={saveViewRefreshKind}
              options={SAVE_VIEW_REFRESH_OPTIONS}
              onValueChange={setSaveViewRefreshKind}
              ariaLabel="Refresh mode"
              disabled={saveViewBusy}
            />
          </div>

          {saveViewRefreshKind === 'local_derived' && (
            <label className="graph-lens-save-popover__field">
              <span className="graph-lens-save-popover__label">Stale after (hours)</span>
              <input
                type="number"
                min={1}
                max={720}
                className="graph-lens-steer-input"
                value={saveViewStaleHours}
                onChange={(event) => setSaveViewStaleHours(event.target.value)}
                disabled={saveViewBusy}
              />
            </label>
          )}

          {saveViewError && (
            <p className="graph-lens-error" role="alert">{saveViewError}</p>
          )}
        </div>
      </AnchoredPopoverModal>

      {schemaModalOpen && (
        <BasilModalDialog
          title="Entity Types & Fields"
          size="wide"
          dialogClassName="graph-lens-schema-modal"
          onClose={() => setSchemaModalOpen(false)}
          testId="graph-lens-schema-modal"
        >
          <EntitySchemaManager
            compact
            onSchemaChanged={() => {
              void loadView(effectiveSpecRef.current, { silent: true });
              void loadSavedViews();
            }}
          />
        </BasilModalDialog>
      )}
    </div>
  );
}
