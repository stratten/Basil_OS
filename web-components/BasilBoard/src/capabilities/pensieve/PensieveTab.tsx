import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BasilModalDialog } from '@shared/dialogs/BasilModalDialog';
import EntitySchemaManager from '@shared/graph/EntitySchemaManager';
import { openDetachedAgentTaskWindow, openExternalUrl } from '../../services/bridge';
import {
  PENSIEVE_OPEN_VIEW_EVENT,
  consumePendingPensieveViewId,
  listSavedGraphViews,
  refreshSavedGraphView,
  saveGraphView,
  type GraphViewNode,
  type GraphViewNodeLink,
  type GraphViewResult,
  type GraphViewSpec,
  type SavedGraphView,
} from './pensieveApi';
import ConstellationView from './constellation/ConstellationView';
import { DEFAULT_DETAIL_LEVEL, MAX_DETAIL_LEVEL, MIN_DETAIL_LEVEL, clampDetailLevel, pageLimitForDetailLevel } from './constellation/constellationDetailLevels';
import { isFinishedWorkState } from './constellation/constellationNodeModel';
import PensieveSteeringPane from './steering/PensieveSteeringPane';
import { usePensieveSteeringSession, type SteeredViewUpdate } from './steering/usePensieveSteeringSession';
import {
  DEFAULT_VIEWS,
  INITIAL_BATCH_LIMIT,
  MAX_PAGE_LIMIT,
  layoutModeForSpec,
  nextPageLimit,
  type PensieveLayoutMode,
  type LensViewOption,
} from './pensieveViews';
import { PENSIEVE_NAVIGATION, openTargetRecord } from './pensieveNavigation';
import { useGraphViewLoader } from './useGraphViewLoader';
import PensieveCardsView from './list/PensieveCardsView';
import PensieveListHost from './list/PensieveListHost';
import { entityTypeKeySet } from './list/ItemMarks';
import PensieveTableView from './list/PensieveTableView';
import PensieveToolbar from './toolbar/PensieveToolbar';
import PensieveFilterBar, { type FocusedEntityFilter } from './toolbar/PensieveFilterBar';
import SaveViewPopover from './toolbar/SaveViewPopover';
import ViewScopeChips from './toolbar/ViewScopeChips';
import UserFilterChips from './toolbar/UserFilterChips';
import ViewFiltersDialog from './ViewFiltersDialog';
import { useTypeVisibility } from './useTypeVisibility';
import { EMPTY_VIEW_EXTRAS, applyViewExtras, type ViewExtras } from './viewExtras';
import {
  initialViewId,
  loadStartupPrefs,
  saveStartupPrefs,
  savedViewIdFromStartup,
  type StartupPrefs,
} from './startupPrefs';
import ViewBodyStatus from './list/ViewBodyStatus';
import { emptyViewNotice } from './emptyViewNotice';
import { useHistoricalRelink } from './useHistoricalRelink';
import { restoreScopeField, steeredScopeChips, type ScopeChip } from './viewScope';
import {
  applyUserHighlights,
  applyUserScope,
  countActiveFilters,
  loadUserViewControls,
  saveUserViewControls,
  type UserViewControls,
} from './viewFilters';
import './PensieveTab.css';

const SEARCH_DEBOUNCE_MS = 200;
/** A solar system shows the focused item's direct links and their links, so its scoped query reaches two hops. */
const FOCUS_SCOPE_MAX_HOPS = 2;
const noopLiveRefresh = () => undefined;

export default function PensieveTab() {
  const [savedViews, setSavedViews] = useState<SavedGraphView[]>([]);
  // What this device opens with. A saved start-up view is applied once the saved views have loaded.
  const [startup, setStartup] = useState<StartupPrefs>(loadStartupPrefs);
  const [viewId, setViewId] = useState<string>(() => initialViewId(startup));
  const [layoutMode, setLayoutMode] = useState<PensieveLayoutMode>(startup.layout ?? 'grouped_cards');
  const [showSpec, setShowSpec] = useState<boolean>(false);
  const [savePopoverOpen, setSavePopoverOpen] = useState<boolean>(false);
  const [schemaModalOpen, setSchemaModalOpen] = useState<boolean>(false);
  const [filtersOpen, setFiltersOpen] = useState<boolean>(false);
  // The filters and highlights the user set in the Filters dialog. They lay over whichever view is active and are kept between launches.
  const [userControls, setUserControls] = useState<UserViewControls>(loadUserViewControls);
  useEffect(() => {
    saveUserViewControls(userControls);
  }, [userControls]);
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [selectedEntityType, setSelectedEntityType] = useState<string | null>(null);
  // The sort and entity types the user chose on the toolbar. They sit on top of the active view and are cleared when another view is chosen.
  const [viewExtras, setViewExtras] = useState<ViewExtras>(EMPTY_VIEW_EXTRAS);
  // null follows the active view's spec; a boolean is the user's explicit archived-task filter choice.
  const [includeArchivedOverride, setIncludeArchivedOverride] = useState<boolean | null>(null);
  const [hideFinishedOverride, setHideFinishedOverride] = useState<boolean | null>(startup.hideFinished);
  const [pageLimit, setPageLimit] = useState<number>(INITIAL_BATCH_LIMIT);
  // How much the constellation draws. It is tied to the shape of the view, so it returns to the default whenever the user changes what the map shows.
  const [detailState, setDetailState] = useState<{ shapeKey: string; level: number }>({ shapeKey: '', level: DEFAULT_DETAIL_LEVEL });
  const [focusEntity, setFocusEntity] = useState<FocusedEntityFilter | null>(null);
  const [expandedLinksByNode, setExpandedLinksByNode] = useState<Record<string, boolean>>({});
  const [steeredSpecOverride, setSteeredSpecOverride] = useState<GraphViewSpec | null>(null);
  // Basil's one-sentence reason for the current override, shown beside the "Set by Basil" chips.
  const [steeredSummary, setSteeredSummary] = useState<string | null>(null);
  const [refreshingView, setRefreshingView] = useState<boolean>(false);
  // The solar system the constellation is showing, reported by ConstellationView; null in the cluster overview.
  const [constellationFocusId, setConstellationFocusId] = useState<string | null>(null);

  const surfaceInstanceIdRef = useRef<string>(
    `gl_${Math.random().toString(36).slice(2, 10)}`,
  );
  // The steering hook is created before the loader, so steered results reach the loader through this ref.
  const adoptResultRef = useRef<((next: GraphViewResult) => void) | null>(null);

  const handleViewSteered = useCallback((update: SteeredViewUpdate) => {
    const steeredSpec = update.spec;
    if (steeredSpec) {
      setSteeredSpecOverride(steeredSpec);
      setSteeredSummary(update.summary);
      // Keep the user on their current tab/layout unless the steering call explicitly asked to switch layouts.
      if (update.layoutExplicitlySet) {
        const steeredLayout = layoutModeForSpec(steeredSpec.layout);
        if (steeredLayout) setLayoutMode(steeredLayout);
      }
    }
    if (update.result) {
      adoptResultRef.current?.(update.result);
    }
  }, []);

  const {
    transcript: steeringTranscript,
    isSubmitting: steeringSubmitting,
    submitPrompt: submitSteeringPrompt,
    startDelegation: startSteeringDelegation,
    dismissDelegation: dismissSteeringDelegation,
    markReplyDraft: markSteeringReplyDraft,
    appendSessionNote,
    releaseOverrideTurn,
    startNewConversation: startNewSteeringConversation,
  } = usePensieveSteeringSession({
    surfaceInstanceId: surfaceInstanceIdRef.current,
    onViewSteered: handleViewSteered,
  });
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
    releaseOverrideTurn();
    setFocusEntity(null);
    setSelectedEntityType(null);
    setViewExtras(EMPTY_VIEW_EXTRAS);
    setPageLimit(INITIAL_BATCH_LIMIT);
    setViewId(`saved:${found.id}`);
    setLayoutMode(layoutModeForSpec(found.spec.layout) ?? 'grouped_cards');
    return true;
  }, [releaseOverrideTurn]);

  const startupAppliedRef = useRef<boolean>(false);
  useEffect(() => {
    if (savedViews.length === 0) return;
    const pendingId = consumePendingPensieveViewId();
    if (pendingId) {
      startupAppliedRef.current = true;
      applySavedViewSelection(pendingId, savedViews);
      return;
    }
    const startupSavedId = savedViewIdFromStartup(startup);
    if (!startupAppliedRef.current && startupSavedId) {
      startupAppliedRef.current = true;
      if (applySavedViewSelection(startupSavedId, savedViews) && startup.layout) setLayoutMode(startup.layout);
    }
  }, [applySavedViewSelection, savedViews, startup]);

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
    window.addEventListener(PENSIEVE_OPEN_VIEW_EVENT, handleOpenEvent);
    return () => window.removeEventListener(PENSIEVE_OPEN_VIEW_EVENT, handleOpenEvent);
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
  const availableEntityTypes = viewExtras.entityTypes ?? baseSpec.entity_types ?? [];
  const activeEntityType = selectedEntityType && availableEntityTypes.includes(selectedEntityType)
    ? selectedEntityType
    : null;
  const includeArchivedTasks = includeArchivedOverride ?? Boolean(baseSpec.include_archived_tasks);
  // The built-in "All Open Work" view lists only unfinished states, so showing finished items must set that state list aside to bring them back. A steered or saved view's own state list is the user's or Basil's explicit choice and is left alone.
  const viewListsOpenStatesOnly = steeredSpecOverride === null
    && activeSavedViewId === null
    && (baseSpec.work_states?.length ?? 0) > 0
    && !(baseSpec.work_states ?? []).some((state) => isFinishedWorkState(state));
  // Finished items are hidden by default in every layout; the toolbar's "Show finished" brings them back. The exception is a view whose own state list names a finished state, such as a saved "done this week" view: hiding finished there would empty the view the user asked for.
  const viewListsFinishedStates = (baseSpec.work_states ?? []).some((state) => isFinishedWorkState(state));
  const hideFinished = hideFinishedOverride ?? (Boolean(baseSpec.hide_finished) || !viewListsFinishedStates);

  const shapeSpec = useMemo<GraphViewSpec>(
    () => applyViewExtras(applyUserHighlights(applyUserScope({
      ...baseSpec,
      ...(viewListsOpenStatesOnly && !hideFinished ? { work_states: null } : {}),
      ...(activeSavedViewId ? { saved_view_id: activeSavedViewId } : {}),
      layout: layoutMode === 'constellation' ? 'constellation_3d' : layoutMode,
      entity_types: activeEntityType ? [activeEntityType] : availableEntityTypes,
      ...(debouncedSearch ? { search_query: debouncedSearch } : {}),
      include_archived_tasks: includeArchivedTasks,
      hide_finished: hideFinished,
    }, userControls.scope), userControls.highlights), viewExtras),
    [activeEntityType, activeSavedViewId, availableEntityTypes, baseSpec, debouncedSearch, hideFinished, includeArchivedTasks, layoutMode, userControls, viewExtras, viewListsOpenStatesOnly],
  );
  // Changes only when the user changes what the map shows (types, filters, search, sort, saved view), never for a refresh of the same view or for paging and highlight styling. The 3D map keeps nodes where they are across live data updates, so this is what tells it to lay everything out again, rather than leaving the items it already drew behind while newly shown hubs land somewhere else.
  const viewShapeKey = useMemo(
    () => JSON.stringify({ ...shapeSpec, limit: undefined, offset: undefined, render_rules: undefined }),
    [shapeSpec],
  );
  const detailLevel = detailState.shapeKey === viewShapeKey ? detailState.level : DEFAULT_DETAIL_LEVEL;
  const setDetailLevel = (level: number) => setDetailState({ shapeKey: viewShapeKey, level: clampDetailLevel(level) });
  // The constellation's page size comes from its detail level, so loading and drawing rise and fall together; the lists page by the page limit.
  const effectiveLimit = layoutMode === 'constellation' ? pageLimitForDetailLevel(detailLevel) : pageLimit;
  const effectiveSpec = useMemo<GraphViewSpec>(() => ({ ...shapeSpec, limit: effectiveLimit }), [shapeSpec, effectiveLimit]);
  const effectiveSpecRef = useRef<GraphViewSpec>(effectiveSpec);
  effectiveSpecRef.current = effectiveSpec;

  const globalView = useGraphViewLoader(effectiveSpec, () => void loadSavedViews());
  const { error, reload, adoptResult } = globalView;
  adoptResultRef.current = adoptResult;

  // Inside a constellation solar system, the focused item's own neighborhood is queried with the same filters, so items cut by the global page limit still appear. The global result stays loaded, so stepping back out is instant.
  const scopedSpec = useMemo<GraphViewSpec | null>(
    () => (layoutMode === 'constellation' && constellationFocusId
      ? { ...shapeSpec, focus_entity_id: constellationFocusId, max_hops: FOCUS_SCOPE_MAX_HOPS, limit: MAX_PAGE_LIMIT }
      : null),
    [constellationFocusId, shapeSpec, layoutMode],
  );
  const scopedView = useGraphViewLoader(scopedSpec, noopLiveRefresh);
  // A scoped result is shown only once it belongs to the current focus; until then the global map stays on screen.
  const scopedActive = scopedSpec !== null
    && scopedView.result !== null
    && scopedView.result.spec.focus_entity_id === constellationFocusId;
  // Types the user switched off in the Types menu are removed from what the layouts draw. The menu itself is given the types of the unfiltered result, so a hidden type can be switched back on.
  const { result, menu: typeVisibilityMenu } = useTypeVisibility(
    scopedActive ? scopedView.result : globalView.result,
    availableEntityTypes,
    viewExtras,
    setViewExtras,
  );
  // A sort the user chose is dropped once a result that was ordered by it says no item in view has that field any more. A result that was not ordered by it is ignored, so a result still on its way cannot clear a sort.
  useEffect(() => {
    if (!viewExtras.sortBy || !result?.sortable_fields) return;
    if (result.spec.sort_by !== viewExtras.sortBy) return;
    if (!result.sortable_fields.some((field) => field.key === viewExtras.sortBy)) {
      setViewExtras((current) => ({ ...current, sortBy: null }));
    }
  }, [result, viewExtras.sortBy]);
  const loading = scopedActive ? scopedView.loading : globalView.loading;
  const hydrating = scopedActive ? scopedView.hydrating : globalView.hydrating;
  const focusLoading = scopedSpec !== null && !scopedActive && !scopedView.error;
  const focusError = scopedSpec !== null && !scopedActive ? scopedView.error : null;
  // The map lays everything out afresh when this changes. The detail level is deliberately not part of it: showing more or less keeps every item that stays visible where it is. A changed view keeps showing the previous result while the new one loads in two steps (a fast first page, then the full batch), so the key only advances once loading has finished. Otherwise the layout is computed from stale or partial data and then frozen, and the items that arrive afterwards land around hubs that have since moved.
  const settledLayoutEpochRef = useRef('');
  if (!loading && !hydrating && !focusLoading) {
    settledLayoutEpochRef.current = `${scopedActive ? `scope:${constellationFocusId}` : 'global'}::${viewShapeKey}`;
  }
  const { refreshSilently: refreshGlobal } = globalView;
  const { refreshSilently: refreshScoped } = scopedView;
  const refreshSilently = useCallback(() => {
    refreshGlobal();
    refreshScoped();
  }, [refreshGlobal, refreshScoped]);

  // What the user is looking at, as a spec the assistant can run itself: the focused solar system and any "Linked to" filter included.
  const displayedSpec = useMemo<GraphViewSpec>(() => {
    const base = scopedSpec ?? effectiveSpec;
    if (!focusEntity) return base;
    return {
      ...base,
      filter_linked_entity_ids: [...(base.filter_linked_entity_ids ?? []).filter((id) => id !== focusEntity.id), focusEntity.id],
    };
  }, [effectiveSpec, focusEntity, scopedSpec]);
  const displayedSpecRef = useRef<GraphViewSpec>(displayedSpec);
  displayedSpecRef.current = displayedSpec;

  const { relinkProgress, startBackfillLinks, cancelBackfillLinks } = useHistoricalRelink(refreshSilently);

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

  const handleSelectView = useCallback((nextViewId: string) => {
    setSteeredSpecOverride(null);
    releaseOverrideTurn();
    setFocusEntity(null);
    setSelectedEntityType(null);
    setViewExtras(EMPTY_VIEW_EXTRAS);
    startupAppliedRef.current = true;
    setPageLimit(INITIAL_BATCH_LIMIT);
    setViewId(nextViewId);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [releaseOverrideTurn]);

  const handleSubmitSteeringPrompt = useCallback((prompt: string, options: { confirmBeforeDelegating: boolean }) => {
    void submitSteeringPrompt(prompt, {
      savedViewId: activeSavedViewId,
      currentSpec: displayedSpecRef.current,
      confirmBeforeDelegating: options.confirmBeforeDelegating,
    });
  }, [activeSavedViewId, submitSteeringPrompt]);

  const handleStartDelegation = useCallback((proposalId: string) => {
    void startSteeringDelegation(proposalId, {
      savedViewId: activeSavedViewId,
      currentSpec: displayedSpecRef.current,
      confirmBeforeDelegating: true,
    });
  }, [activeSavedViewId, startSteeringDelegation]);

  const handleTriggerRefresh = useCallback(async () => {
    if (!activeSavedViewId || refreshingView) return;
    setRefreshingView(true);
    try {
      const resp = await refreshSavedGraphView(activeSavedViewId);
      appendSessionNote(resp.message || 'Refresh started.', resp.agent_task_id ?? null);
    } catch (err: unknown) {
      appendSessionNote(err instanceof Error ? err.message : 'Could not start refresh.');
    } finally {
      setRefreshingView(false);
    }
  }, [activeSavedViewId, appendSessionNote, refreshingView]);

  const scopeChips = useMemo(
    () => steeredScopeChips(
      activeView.spec,
      steeredSpecOverride,
      (id) => result?.nodes.find((node) => node.id === id)?.display_name ?? 'an item',
    ),
    [activeView.spec, result, steeredSpecOverride],
  );

  const handleRemoveScopeChip = useCallback((chip: ScopeChip) => {
    setSteeredSpecOverride((current) => (current ? restoreScopeField(current, activeView.spec, chip.key) : current));
    setPageLimit(INITIAL_BATCH_LIMIT);
  }, [activeView.spec]);

  const handleUndoSteering = useCallback(() => {
    setSteeredSpecOverride(null);
    releaseOverrideTurn();
    appendSessionNote('Restored the view from before Basil reshaped it.');
  }, [appendSessionNote, releaseOverrideTurn]);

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
    releaseOverrideTurn();
    setViewId(`saved:${saved.id}`);
    appendSessionNote(`Saved "${saved.name}" to Pensieve views.`);
  }, [appendSessionNote, loadSavedViews, releaseOverrideTurn]);

  const handleViewSaved = useCallback(async (saved: SavedGraphView, mode: 'new' | 'update') => {
    await loadSavedViews();
    setSteeredSpecOverride(null);
    releaseOverrideTurn();
    setViewId(`saved:${saved.id}`);
    setSavePopoverOpen(false);
    appendSessionNote(mode === 'update'
      ? `Updated saved view "${saved.name}".`
      : `Saved "${saved.name}" to Pensieve views.`);
  }, [appendSessionNote, loadSavedViews, releaseOverrideTurn]);

  const handleViewDeleted = useCallback(async (removedName: string) => {
    await loadSavedViews();
    setSteeredSpecOverride(null);
    releaseOverrideTurn();
    setViewId(DEFAULT_VIEWS[0].id);
    setSavePopoverOpen(false);
    appendSessionNote(`Deleted saved view "${removedName}".`);
  }, [appendSessionNote, loadSavedViews, releaseOverrideTurn]);

  const getSpecToSave = useCallback(() => effectiveSpecRef.current, []);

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

  // The map keeps its place, meaning the solar system the user is in, their history, and what they selected, when a live change leaves it with nothing to show, for example when an agent closes the last open item under a filter that hides finished work. Unmounting it would reset all of that and drop the user back at the global overview. It is released only when the user leaves the map or picks another view.
  const keptConstellationViewRef = useRef<string | null>(null);
  if (layoutMode !== 'constellation') keptConstellationViewRef.current = null;
  else if (visibleNodes.length > 0) keptConstellationViewRef.current = viewId;
  const keepConstellationMounted = layoutMode === 'constellation' && keptConstellationViewRef.current === viewId;

  // The constellation rebuilds its scene, and the 3D map its GPU line buffers, whenever this object changes, so it must change only with the data.
  const constellationResult = useMemo(
    () => (result ? { ...result, nodes: visibleNodes } : null),
    [result, visibleNodes],
  );

  const nodeById = useMemo(() => new Map(visibleNodes.map((n) => [n.id, n])), [visibleNodes]);
  const entityTypeKeys = useMemo(() => entityTypeKeySet(result?.type_definitions), [result?.type_definitions]);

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

  const loadedCount = result?.stats.node_count ?? 0;
  const totalMatching = result?.stats.total_matching_count;
  const hasMore = !scopedActive && Boolean(result?.stats.has_more) && loadedCount < MAX_PAGE_LIMIT;
  const focusScopeName = scopedActive && constellationFocusId
    ? (result?.nodes.find((node) => node.id === constellationFocusId)?.display_name ?? 'selected item')
    : null;
  const handleShowMore = () => setPageLimit(nextPageLimit);
  const listViewProps = {
    expandedLinksByKey: expandedLinksByNode,
    onToggleLinksExpanded: toggleNodeLinksExpanded,
    onSelectLink: handleSelectLink,
  };

  return (
    <div className="pensieve-root" aria-label="Pensieve">
      <header className="pensieve-header">
        <PensieveToolbar
          viewOptions={viewOptions}
          activeViewId={activeView.id}
          onSelectView={handleSelectView}
          layoutMode={layoutMode}
          onLayoutModeChange={setLayoutMode}
          saveViewAnchorRef={saveViewAnchorRef}
          savePopoverOpen={savePopoverOpen}
          onToggleSavePopover={() => setSavePopoverOpen((open) => !open)}
          activeSavedViewName={activeSavedView?.name ?? null}
          schemaModalOpen={schemaModalOpen}
          onOpenSchemaModal={() => setSchemaModalOpen(true)}
          relinkProgress={relinkProgress}
          onStartBackfillLinks={() => void startBackfillLinks()}
          onCancelBackfillLinks={() => void cancelBackfillLinks()}
          showSpec={showSpec}
          onToggleSpec={() => setShowSpec((v) => !v)}
        />

        <PensieveFilterBar
          searchInput={searchInput}
          onSearchInputChange={(value) => {
            setPageLimit(INITIAL_BATCH_LIMIT);
            setSearchInput(value);
          }}
          onClearSearch={() => {
            setSearchInput('');
            setDebouncedSearch('');
          }}
          availableEntityTypes={availableEntityTypes}
          activeEntityType={activeEntityType}
          onShowAllTypes={() => {
            setSelectedEntityType(null);
            setPageLimit(INITIAL_BATCH_LIMIT);
          }}
          onToggleEntityType={(entityType) => {
            setSelectedEntityType((current) => (current === entityType ? null : entityType));
            setPageLimit(INITIAL_BATCH_LIMIT);
          }}
          result={result}
          loading={loading}
          hydrating={hydrating}
          focusScopeName={focusScopeName}
          focusLoading={focusLoading}
          focusError={focusError}
          includeArchivedTasks={includeArchivedTasks}
          onToggleArchived={() => {
            setIncludeArchivedOverride(!includeArchivedTasks);
            setPageLimit(INITIAL_BATCH_LIMIT);
          }}
          hideFinished={hideFinished}
          onToggleHideFinished={() => {
            setHideFinishedOverride(!hideFinished);
            setPageLimit(INITIAL_BATCH_LIMIT);
          }}
          activeFilterCount={countActiveFilters(userControls.scope) + userControls.highlights.length}
          onOpenFilters={() => setFiltersOpen(true)}
          sortableFields={result?.sortable_fields}
          sortBy={viewExtras.sortBy ?? result?.spec.sort_by ?? null}
          sortDir={viewExtras.sortBy ? viewExtras.sortDir : (result?.spec.sort_dir ?? 'desc')}
          onSortChange={(sortBy, sortDir) => {
            setViewExtras((current) => ({ ...current, sortBy, sortDir }));
            setPageLimit(INITIAL_BATCH_LIMIT);
          }}
          viewTypes={baseSpec.entity_types ?? []}
          typeOverride={viewExtras.entityTypes}
          typeVisibility={typeVisibilityMenu}
          onTypesChange={(types) => {
            setViewExtras((current) => ({ ...current, entityTypes: types }));
            setSelectedEntityType(null);
            setPageLimit(INITIAL_BATCH_LIMIT);
          }}
          focusEntity={focusEntity}
          onClearFocus={() => setFocusEntity(null)}
        />

        <ViewScopeChips
          chips={scopeChips}
          summary={steeredSummary}
          onRemoveChip={handleRemoveScopeChip}
          onUndoAll={handleUndoSteering}
        />

        <UserFilterChips
          controls={userControls}
          onChange={(next) => {
            setUserControls(next);
            setPageLimit(INITIAL_BATCH_LIMIT);
          }}
          onEdit={() => setFiltersOpen(true)}
        />
      </header>

      <div className="pensieve-workspace">
      <div className="pensieve-main">
      <PensieveListHost
        enabled={layoutMode !== 'constellation'}
        result={result}
        nodes={visibleNodes}
        navigation={PENSIEVE_NAVIGATION}
        resetKey={`${viewId}|${layoutMode}`}
        onFocusEntity={setFocusEntity}
        onGraphChanged={refreshSilently}
      >
      <div
        ref={bodyRef}
        className={`pensieve-body${layoutMode === 'constellation' ? ' pensieve-body--constellation' : ''}${loading && result ? ' pensieve-body--loading' : ''}`}
      >
        <ViewBodyStatus
          result={result}
          showSpec={showSpec}
          loading={loading}
          error={error}
          visibleNodeCount={visibleNodes.length}
          onRetry={reload}
          emptyNotice={emptyViewNotice({ hideFinished, viewListsOpenStatesOnly })}
          onEmptyNoticeAction={() => {
            setHideFinishedOverride(false);
            setPageLimit(INITIAL_BATCH_LIMIT);
          }}
        />

        {constellationResult && (visibleNodes.length > 0 || keepConstellationMounted) && layoutMode === 'constellation' && (
          <ConstellationView
            result={constellationResult}
            navigation={PENSIEVE_NAVIGATION}
            onGraphChanged={refreshSilently}
            viewFocusId={baseSpec.focus_entity_id ?? null}
            onFocusChange={setConstellationFocusId}
            layoutEpoch={settledLayoutEpochRef.current}
            detail={{
              level: detailLevel,
              minLevel: MIN_DETAIL_LEVEL,
              maxLevel: MAX_DETAIL_LEVEL,
              moreResultsAvailable: !scopedActive && Boolean(result?.stats.has_more),
              loading: loading || hydrating,
              onChange: setDetailLevel,
            }}
          />
        )}

      {result && visibleNodes.length > 0 && layoutMode === 'grouped_cards' && (
        <PensieveCardsView
          groups={visibleGroups}
          nodeById={nodeById}
          entityTypeKeys={entityTypeKeys}
          onOpenNode={handleOpenNode}
          {...listViewProps}
        />
      )}

      {result && visibleNodes.length > 0 && layoutMode === 'table' && (
        <PensieveTableView
          nodes={visibleNodes}
          attributeDefinitions={result.attribute_definitions}
          specColumns={result.spec.columns}
          onOpenNode={handleOpenNode}
          {...listViewProps}
        />
      )}

      {layoutMode !== 'constellation' && result && hasMore && (
        <div className="pensieve-pagination">
          <button
            type="button"
            className="pensieve-btn"
            disabled={loading || hydrating}
            onClick={handleShowMore}
          >
            {loading || hydrating ? 'Loading...' : `Show more (${loadedCount} of ${totalMatching})`}
          </button>
        </div>
      )}
      </div>
      </PensieveListHost>

      </div>

      <PensieveSteeringPane
        transcript={steeringTranscript}
        isSubmitting={steeringSubmitting}
        savedViewId={activeSavedViewId}
        freshness={result?.freshness ?? null}
        refreshing={refreshingView}
        onSubmitPrompt={handleSubmitSteeringPrompt}
        onStartDelegation={handleStartDelegation}
        onDismissDelegation={dismissSteeringDelegation}
        onMarkReplyDraft={markSteeringReplyDraft}
        onStartNewConversation={startNewSteeringConversation}
        onTriggerRefresh={() => void handleTriggerRefresh()}
        onUndoSteering={handleUndoSteering}
        onSaveSteeredView={handleSaveSteeredView}
        onOpenAgentTask={handleOpenAgentTaskFromBar}
      />
      </div>

      <SaveViewPopover
        isOpen={savePopoverOpen}
        anchorRef={saveViewAnchorRef}
        activeSavedView={activeSavedView}
        defaultName={effectiveSpec.title || activeView.label || 'Custom view'}
        getSpecToSave={getSpecToSave}
        onClose={() => setSavePopoverOpen(false)}
        onSaved={handleViewSaved}
        onDeleted={handleViewDeleted}
      />

      {schemaModalOpen && (
        <BasilModalDialog
          title="Entity Types & Fields"
          size="wide"
          dialogClassName="pensieve-schema-modal"
          onClose={() => setSchemaModalOpen(false)}
          testId="pensieve-schema-modal"
        >
          <EntitySchemaManager
            compact
            onSchemaChanged={() => {
              refreshSilently();
              void loadSavedViews();
            }}
          />
        </BasilModalDialog>
      )}

      {filtersOpen && (
        <ViewFiltersDialog
          controls={userControls}
          fields={result?.sortable_fields}
          attributeDefinitions={result?.attribute_definitions}
          entityTypes={activeEntityType ? [activeEntityType] : availableEntityTypes}
          startup={{
            value: startup,
            viewChoices: viewOptions.map((view) => ({ value: view.id, label: view.label })),
            onChange: (next) => {
              setStartup(next);
              saveStartupPrefs(next);
            },
          }}
          onApply={(next) => {
            setUserControls(next);
            setPageLimit(INITIAL_BATCH_LIMIT);
          }}
          onClose={() => setFiltersOpen(false)}
        />
      )}
    </div>
  );
}
