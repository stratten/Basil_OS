import { useCallback, useEffect, useRef, useState } from 'react';
import { basilBoardWebSocket } from '../../services/websocket';
import { queryGraphView, type GraphViewResult, type GraphViewSpec } from './pensieveApi';
import { BATCH_STEP, INITIAL_BATCH_LIMIT } from './pensieveViews';

const LIVE_REFRESH_DEBOUNCE_MS = 250;

const LIVE_REFRESH_EVENT_TYPES = new Set([
  'entity_graph_updated',
  'agent_checklist_updated',
  'agent_task_result',
  'agent_task_created',
  'agent_task_canceled',
  'agent_tasks_changed',
  'agent_task_outcome_update',
  'agent_task_title',
  'agent_task_follow_up_changed',
  'todo_created',
  'todo_updated',
  'todo_deleted',
  'todos_changed',
  'meeting_updated',
]);

/** Determine whether an incoming WebSocket event can plausibly affect the currently filtered Pensieve view. */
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
    n.pending_agent_action ? 1 : 0,
    n.paused ? 1 : 0,
    n.unread ? 1 : 0,
    n.decision_staged ? 1 : 0,
    n.decision_pending ? 1 : 0,
    n.degree,
    n.summary ?? '',
    n.due_at ?? '',
    n.next_follow_up_at ?? '',
    n.hop_distance ?? '',
    n.is_overdue ? 1 : 0,
    n.is_stale_external ? 1 : 0,
    n.has_local_work_links === undefined ? '' : (n.has_local_work_links ? 1 : 0),
    n.attributes,
    // A linked item is drawn from its link when the view did not return it, so everything its rings and dots show has to be part of the fingerprint.
    n.links?.map((l) => `${l.edge_id}:${l.entity_id}:${l.edge_type}:${l.state}:${l.display_name}:${l.work_state ?? ''}:${l.waiting_on_user ? 1 : 0}:${l.pending_agent_action ? 1 : 0}:${l.paused ? 1 : 0}:${l.decision_pending ? 1 : 0}:${l.decision_staged ? 1 : 0}:${l.unread ? 1 : 0}:${l.next_follow_up_at ?? ''}`) ?? [],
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

export interface GraphViewLoader {
  result: GraphViewResult | null;
  loading: boolean;
  hydrating: boolean;
  error: string | null;
  /** Visible reload of the current spec, used by Retry. */
  reload: () => void;
  /** Background refresh of the current spec that never blanks the view and skips no-op updates. */
  refreshSilently: () => void;
  /** Adopts a result produced elsewhere (a steering turn) as the current one. */
  adoptResult: (next: GraphViewResult) => void;
}

/**
 * Loads `spec` whenever it changes: paints a fast first page, hydrates to BATCH_STEP in the background, and keeps the result fresh from WebSocket events, reconnects, and tab visibility.
 * A null `spec` leaves the loader idle: any request in flight is discarded, the result is cleared, and live events trigger nothing.
 * `onLiveRefresh` runs alongside each debounced live refresh.
 */
export function useGraphViewLoader(spec: GraphViewSpec | null, onLiveRefresh: () => void): GraphViewLoader {
  const [result, setResult] = useState<GraphViewResult | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [hydrating, setHydrating] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  // Background hydration has its own sequence so a silent refresh that supersedes its result cannot leave the "Loading more" indicator stuck on.
  const hydrationSeqRef = useRef(0);
  const resultFingerprintRef = useRef<string | null>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const specRef = useRef(spec);
  specRef.current = spec;
  const onLiveRefreshRef = useRef(onLiveRefresh);
  onLiveRefreshRef.current = onLiveRefresh;

  const loadView = useCallback(async (requested: GraphViewSpec, options: { silent?: boolean; progressive?: boolean } = {}) => {
    const seq = ++requestSeqRef.current;
    // The initial page always hydrates to BATCH_STEP, so silent refreshes request at least that many items instead of shrinking the map back to the first page.
    const requestSpec = options.silent
      ? { ...requested, limit: Math.max(requested.limit ?? INITIAL_BATCH_LIMIT, BATCH_STEP) }
      : requested;
    if (!options.silent) {
      hydrationSeqRef.current += 1;
      setLoading(true);
      setHydrating(false);
      setError(null);
    }
    try {
      const next = await queryGraphView(requestSpec);
      if (requestSeqRef.current !== seq) return;
      const nextFingerprint = computeGraphViewResultFingerprint(next);
      if (!options.silent || nextFingerprint !== resultFingerprintRef.current) {
        resultFingerprintRef.current = nextFingerprint;
        setResult(next);
      }
      setError(null);
      // The latest request owns the loading state, including a silent refresh that superseded a visible load.
      setLoading(false);
      if (options.silent) {
        // A silent refresh already fetched at least BATCH_STEP items, which satisfies any pending hydration.
        hydrationSeqRef.current += 1;
        setHydrating(false);
      }

      // After painting the fast initial above-the-fold batch, hydrate up to BATCH_STEP in the background without blanking or dimming the visible cards.
      if (
        options.progressive
        && (requested.limit ?? INITIAL_BATCH_LIMIT) === INITIAL_BATCH_LIMIT
        && next.stats.has_more
      ) {
        const hydrationSeq = ++hydrationSeqRef.current;
        setHydrating(true);
        try {
          const hydrated = await queryGraphView({ ...requested, limit: BATCH_STEP });
          if (requestSeqRef.current === seq) {
            const hydratedFingerprint = computeGraphViewResultFingerprint(hydrated);
            if (hydratedFingerprint !== resultFingerprintRef.current) {
              resultFingerprintRef.current = hydratedFingerprint;
              setResult(hydrated);
            }
          }
        } catch {
          // Keep the already-rendered initial batch intact if background hydration fails.
        } finally {
          if (hydrationSeqRef.current === hydrationSeq) {
            setHydrating(false);
          }
        }
      }
    } catch (err: unknown) {
      if (requestSeqRef.current !== seq) return;
      if (!options.silent) {
        setError(err instanceof Error ? err.message : 'Failed to load Pensieve.');
      }
      setLoading(false);
    }
  }, []);

  const pageLimit = spec?.limit ?? INITIAL_BATCH_LIMIT;
  useEffect(() => {
    if (!spec) {
      requestSeqRef.current += 1;
      hydrationSeqRef.current += 1;
      resultFingerprintRef.current = null;
      setResult(null);
      setLoading(false);
      setHydrating(false);
      setError(null);
      return;
    }
    void loadView(spec, { progressive: pageLimit === INITIAL_BATCH_LIMIT });
  }, [spec, loadView, pageLimit]);

  const reload = useCallback(() => {
    const current = specRef.current;
    if (!current) return;
    void loadView(current, { progressive: (current.limit ?? INITIAL_BATCH_LIMIT) === INITIAL_BATCH_LIMIT });
  }, [loadView]);

  const refreshSilently = useCallback(() => {
    if (specRef.current) void loadView(specRef.current, { silent: true });
  }, [loadView]);

  const adoptResult = useCallback((next: GraphViewResult) => {
    resultFingerprintRef.current = computeGraphViewResultFingerprint(next);
    setResult(next);
    setLoading(false);
  }, []);

  const scheduleSilentRefresh = useCallback(() => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      if (!specRef.current) return;
      void loadView(specRef.current, { silent: true });
      onLiveRefreshRef.current();
    }, LIVE_REFRESH_DEBOUNCE_MS);
  }, [loadView]);

  // Keep Pensieve counts and links fresh in real time whenever tasks, checklists, to-dos, meetings, or graph edges change.
  useEffect(() => {
    const unsubscribeEvents = typeof basilBoardWebSocket?.subscribe === 'function'
      ? basilBoardWebSocket.subscribe((event) => {
          const payload = event as unknown as Record<string, unknown>;
          const eventType = typeof payload?.event_type === 'string'
            ? payload.event_type
            : (typeof payload?.type === 'string' ? payload.type : '');
          if (eventType === 'graph_view_steered' || payload?.session_type === 'surface_steering') {
            return;
          }
          if (
            (
              LIVE_REFRESH_EVENT_TYPES.has(eventType)
              || typeof payload?.agent_task_id === 'string'
              || typeof payload?.todo_id === 'string'
              || typeof payload?.entity_id === 'string'
            )
            && specRef.current !== null
            && isEventRelevantToSpec(eventType, payload, specRef.current)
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

  return { result, loading, hydrating, error, reload, refreshSilently, adoptResult };
}
