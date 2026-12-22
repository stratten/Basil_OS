import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TransitionEvent } from 'react';
import type {
  AgentState,
  CaptureStateMessage,
  DisplayableAgentTask,
  StepDetailEntry,
  ValidationRunFocusRequest,
} from '../types';
import ResultContent from '../components/result/ResultContent';
import ApprovalSetOverlay from '../components/approval/ApprovalSetOverlay';
import ConnectionTokenOverlay from '../components/interaction/ConnectionTokenOverlay';
import CheckpointFlow from '../components/checkpoint/CheckpointFlow';
import CheckpointReopenCard from '../components/checkpoint/CheckpointReopenCard';
import CheckpointRecoveryCard from '../components/checkpoint/CheckpointRecoveryCard';
import { questionNeedsRecovery } from '../components/interaction/pendingQuestion';
import InlineCapture from '../components/InlineCapture';
import TextFollowUp from '../components/followUp/TextFollowUp';
import ChecklistWindow from '../components/checklist/ChecklistWindow';
import DecisionsDock from '../components/checklist/DecisionsDock';
import BackgroundJobsTray from '../components/jobs/BackgroundJobsTray';
import { ModalHostContext } from '../../../shared/dialogs/ModalHostContext';
import { useModalCoverMarker } from './useModalCoverMarker';
import InlinePromptDock from '../components/interaction/InlinePromptDock';
import { refreshApprovalPresentationFromBackend, setApprovalPresentationForChat, useApprovalPresentation } from './display/approvalPresentationPreference';
import { deliverDecisionMessage } from './agents/sendNoteToRun';
import RunControlComposer from '../components/followUp/RunControlComposer';
import { checkpointAcceptsTypedNote } from '../components/interaction/answerWithNote';
import { userInteractionsFromTimeline } from '../components/interaction/userInteractions';
import ExecutionDetailTray from '../components/ExecutionDetailTray';
import { deriveAgentTaskArtifacts } from '../components/artifacts/artifactDerivation';
import {
  canProbeLiveArtifactPreview,
  hasCurrentArtifactFile,
  selectArtifactsForPreview,
} from '../components/artifacts/artifactPreviewEligibility';
import {
  artifactReviewFingerprint,
  recordArtifactReviewFingerprints,
  selectArtifactForAutoOpen,
} from '../components/artifacts/artifactReviewAutoOpen';
import { deriveAgentRunOverviewPresentation, deriveAgentRunPresentation } from '../components/run/agentRunPresentation';
import { deriveAgentTaskRunFocusSummaries, resolveFocusedRun } from '../components/run/agentTaskRunFocus';
import { AgentRunRail } from '../components/run/AgentRunRail';
import type { RunNavigationRequest, RunNavigationTarget } from '../components/run/runNavigation';
import { checkFilePreviewAvailability, reportValidationRunFocused } from '../services/bridge';
import { usePresenceTransition } from '@shared/motion/usePresenceTransition';
import CollapsibleRegion from '@shared/disclosure/CollapsibleRegion';
import { useSearchFocus } from '@shared/search/searchFocusStore';
import { chainKeyOf } from '../store/chainKey';
import { getTurnTimelineStatus, requestTurnTimeline, useTurnTimelines } from '../store/turnTimelineStore';

interface Props {
  displaySource: DisplayableAgentTask;
  selectedAgent: AgentState | null;
  detailTrayOpen: boolean;
  detailTrayWidth: number;
  onDetailTrayWidthChange: (width: number) => void;
  onDetailTrayModeChange: (mode: 'overview' | 'detail' | 'preview') => void;
  onDetailTrayResizingChange?: (isResizing: boolean) => void;
  selectedDetail: StepDetailEntry | undefined;
  selectedDetailId: string | null;
  selectedDetailOwnerId: string | null;
  followLatestDetail: boolean;
  hasNewerDetail: boolean;
  textFollowUpMode: boolean;
  isProcessing: boolean;
  captureState: CaptureStateMessage | null;
  onRetry: (modelId?: string) => void;
  onContinue: () => void;
  onSelectDetail: (ownerTaskId: string, detail: StepDetailEntry, isLatest: boolean) => void;
  onCancelTextFollowUp: () => void;
  /** Ends the running task. The note box offers it as Stop beside Pause. */
  onCancelRunning: () => void;
  isCanceling: boolean;
  onStartVoiceFollowUp: () => void;
  onOpenDetailTray: (mode?: 'overview' | 'detail' | 'preview') => void;
  onCloseDetailTray: () => void;
  onJumpToLatestDetail: () => void;
  validationRunRequest?: ValidationRunFocusRequest | null;
  validationManagedHistoryRestoreRequestId?: string | null;
}

export function AgentTaskDetailSurface({
  displaySource,
  selectedAgent,
  detailTrayOpen,
  detailTrayWidth,
  onDetailTrayWidthChange,
  onDetailTrayModeChange,
  onDetailTrayResizingChange,
  selectedDetail,
  selectedDetailId,
  selectedDetailOwnerId,
  followLatestDetail,
  hasNewerDetail,
  textFollowUpMode,
  isProcessing,
  captureState,
  onRetry,
  onContinue,
  onSelectDetail,
  onCancelTextFollowUp,
  onCancelRunning,
  isCanceling,
  onStartVoiceFollowUp,
  onOpenDetailTray,
  onCloseDetailTray,
  onJumpToLatestDetail,
  validationRunRequest,
  validationManagedHistoryRestoreRequestId,
}: Props) {
  // The main pane is where this surface's modals are drawn, so a dialog dims and blurs the result and leaves the sidebar and the detail tray usable, as the "input needed" dialog does.
  const [modalHost, setModalHost] = useState<HTMLElement | null>(null);
  useModalCoverMarker(modalHost);
  const [artifactPreviewId, setArtifactPreviewId] = useState<string>();
  const [focusedRunId, setFocusedRunId] = useState<string>();
  const [showRunOverview, setShowRunOverview] = useState(false);
  const [locationRunId, setLocationRunId] = useState<string>();
  const [peekedRunIds, setPeekedRunIds] = useState<string[]>([]);
  const [navigationRequest, setNavigationRequest] = useState<RunNavigationRequest | null>(null);
  const [pendingDocumentRunId, setPendingDocumentRunId] = useState<string>();
  const navigationNonceRef = useRef(0);
  const [availablePreviewPaths, setAvailablePreviewPaths] = useState<Set<string>>(new Set());
  const [isPreviewAvailabilityResolved, setIsPreviewAvailabilityResolved] = useState(false);
  const [previewAvailabilityRunId, setPreviewAvailabilityRunId] = useState<string>();
  const seenReviewFingerprints = useRef(new Map<string, string>());
  const dismissedReviewFingerprints = useRef(new Map<string, string>());
  const hasReviewBaseline = useRef(false);
  const lastReportedValidationRequestId = useRef<string>();
  // A long chain loads its older runs without their step-by-step activity. A run's complete timeline is fetched only when this window needs its phase chips, and replaces the lean one here once it arrives.
  const { loaded: loadedTurnTimelines } = useTurnTimelines();
  const runs = useMemo(
    () => deriveAgentTaskRunFocusSummaries(displaySource, isProcessing, loadedTurnTimelines),
    [
      loadedTurnTimelines,
      displaySource,
      displaySource.agentTaskHistory,
      displaySource.agentTaskHistory.length,
      displaySource.executionTimeline,
      displaySource.executionTimeline.length,
      displaySource.originalPrompt,
      displaySource.outcome,
      displaySource.status,
      displaySource.verificationStatus,
      displaySource.structuredFiles,
      displaySource.structuredFiles.length,
      displaySource.timestamp,
      isProcessing,
    ],
  );
  const focusedRun = useMemo(
    () => resolveFocusedRun(runs, focusedRunId),
    [runs, focusedRunId],
  );
  // The rail and the task map draw phase chips only for the run in focus, the run the reader is at, and the runs they opened in the map, so those are the only lean runs worth completing.
  useEffect(() => {
    const wanted = new Set<string>([focusedRun.id, ...(locationRunId ? [locationRunId] : []), ...peekedRunIds]);
    for (const run of runs) {
      // Only an idle run is requested here: a failed fetch publishes a change, and asking again from that change would retry forever. The run's own Activity row offers the retry.
      if (wanted.has(run.id) && run.timelineComplete === false && getTurnTimelineStatus(run.id) === 'idle') {
        requestTurnTimeline(run.id, { priority: true });
      }
    }
  }, [runs, focusedRun.id, locationRunId, peekedRunIds]);
  const artifacts = useMemo(
    () => deriveAgentTaskArtifacts(focusedRun.structuredFiles, focusedRun.executionTimeline),
    [focusedRun.executionTimeline, focusedRun.structuredFiles],
  );
  const previewArtifacts = useMemo(
    () => selectArtifactsForPreview(artifacts.all, availablePreviewPaths),
    [artifacts.all, availablePreviewPaths],
  );
  const previewArtifactGroups = useMemo(() => ({
    all: previewArtifacts,
    produced: previewArtifacts.filter(artifact => artifact.group === 'produced'),
    retrieved: previewArtifacts.filter(artifact => artifact.group === 'retrieved'),
    ungrouped: previewArtifacts.filter(artifact => artifact.group === 'ungrouped'),
  }), [previewArtifacts]);
  const runPresentation = useMemo(
    () => deriveAgentRunPresentation(
      focusedRun.executionTimeline,
      focusedRun.taskStatus,
      focusedRun.isProcessing,
      focusedRun.outcome,
      focusedRun.verificationStatus,
    ),
    [focusedRun.executionTimeline, focusedRun.isProcessing, focusedRun.outcome, focusedRun.taskStatus, focusedRun.verificationStatus],
  );
  const previewArtifact = previewArtifacts.find(artifact => artifact.artifactId === artifactPreviewId);
  const isPreviewArtifactFileAvailable = Boolean(
    previewArtifact
    && isPreviewAvailabilityResolved
    && hasCurrentArtifactFile(previewArtifact)
    && availablePreviewPaths.has(previewArtifact.localPath),
  );
  const runOverview = useMemo(
    () => deriveAgentRunOverviewPresentation(runPresentation),
    [runPresentation],
  );
  const hasRunRailContent = useMemo(
    () => runs.some(run => {
      const presentation = deriveAgentRunPresentation(
        run.executionTimeline,
        run.taskStatus,
        run.isProcessing,
        run.outcome,
        run.verificationStatus,
      );
      return deriveAgentRunOverviewPresentation(presentation).stages.length > 0 || run.documentCount > 0;
    }),
    [runs],
  );
  const trayPresence = usePresenceTransition(detailTrayOpen);
  // While a run is still working, the collapsed rail stays visible beside an open document so the current status is never lost; the run overview itself is not shown there.
  const showRailBesidePreview = Boolean(previewArtifact) && isProcessing;
  const railPresence = usePresenceTransition((!detailTrayOpen || showRailBesidePreview) && hasRunRailContent);
  const approvalVisible = Boolean(
    selectedAgent?.showApprovalPrompt && selectedAgent.approvalRequests.length,
  );
  const tokenConnectVisible = Boolean(
    selectedAgent?.showTokenConnectPrompt && selectedAgent.tokenConnectRequest,
  );
  const checkpointVisible = Boolean(selectedAgent?.showCheckpointPrompt && selectedAgent.currentCheckpoint);
  const inlineCheckpointVisible = Boolean(selectedAgent?.inlineCheckpoint && !selectedAgent.showCheckpointPrompt);
  const skippedCheckpoint = selectedAgent?.status === 'awaitingInput'
    && !selectedAgent.showCheckpointPrompt
    && !selectedAgent.inlineCheckpoint
    ? selectedAgent.currentCheckpoint
    : undefined;
  // The run says it is waiting for an answer but this window holds no question to show (the question event never reached it, or it was cleared). Without this the task reads "waiting for your answer" with nothing to click.
  const questionRecovery = skippedCheckpoint ? undefined : questionNeedsRecovery(selectedAgent);
  const followUpVisible = textFollowUpMode || displaySource.status === 'completed' || displaySource.status === 'failed';
  const approvalPresence = usePresenceTransition(approvalVisible);
  const tokenConnectPresence = usePresenceTransition(tokenConnectVisible);
  const checkpointPresence = usePresenceTransition(checkpointVisible);
  const inlineCheckpointPresence = usePresenceTransition(inlineCheckpointVisible);
  const followUpPresence = usePresenceTransition(followUpVisible);
  // A run parked on a question has nothing to pause or read a note, but the question this window holds can be answered by typing, so the note box stays available and its text becomes the answer.
  const awaitingNoteCheckpoint = skippedCheckpoint && checkpointAcceptsTypedNote(skippedCheckpoint) ? skippedCheckpoint : undefined;
  const runControlMode: 'running' | 'paused' | 'awaiting' | null = followUpVisible || approvalVisible || tokenConnectVisible || checkpointVisible || inlineCheckpointVisible
    ? null
    : displaySource.status === 'paused'
      ? 'paused'
      // A new turn starts at processing locally, but backend hydration can step it back to capturing and routing before it settles. The note box stays mounted through that so it does not blink out and back in; a note sent before Basil can read one gets the backend's "try again in a moment" reply.
      : displaySource.status === 'processing' || displaySource.status === 'routing' || displaySource.status === 'capturing'
        ? 'running'
        : awaitingNoteCheckpoint ? 'awaiting' : null;
  const runControlPresence = usePresenceTransition(runControlMode !== null);
  // While a voice follow-up records, the listening card takes the place of the text boxes. They fold away rather than unmount, so a half-typed draft and each box's own fold state survive the recording.
  const listeningForFollowUp = captureState?.isCapturing === true && captureState.type === 'followUp';
  const capturePresence = usePresenceTransition(captureState?.isCapturing === true);
  // The card keeps showing the last live state while it eases out, because the incoming state is already "not capturing" by then.
  const retainedCaptureState = useRef<CaptureStateMessage | null>(null);
  if (captureState?.isCapturing) retainedCaptureState.current = captureState;
  const retainedRunControlMode = useRef<'running' | 'paused' | 'awaiting'>(runControlMode ?? 'running');
  if (runControlMode) retainedRunControlMode.current = runControlMode;
  const runControlTurnId = displaySource.currentTurnTaskId || displaySource.agentTaskId;
  // The checklist, the follow-up and note boxes, and their fold state belong to the whole chain, so every surface keys them the same way, through one function.
  const chainKey = chainKeyOf(displaySource);
  const checklistRootId = chainKey;
  // Where this chat's command approvals and questions are shown follows the setting until the reader moves them in this chat. Moving them only changes this chat.
  const approvalPresentation = useApprovalPresentation(chainKey);
  const promptsInline = approvalPresentation === 'inline';
  const moveApprovalsToPresentation = (value: 'popup' | 'inline') => setApprovalPresentationForChat(chainKey, value);
  // The setting is read when the window starts, so a change made in Settings since then is picked up as a prompt arrives.
  const promptPending = approvalVisible || checkpointVisible;
  useEffect(() => {
    if (promptPending) void refreshApprovalPresentationFromBackend();
  }, [promptPending]);
  const connectionLost = useMemo(
    () => displaySource.status === 'paused'
      && userInteractionsFromTimeline(displaySource.executionTimeline)
        .some(interaction => interaction.kind === 'connection_lost' && interaction.status === 'waiting'),
    [displaySource.status, displaySource.executionTimeline, displaySource.executionTimeline.length],
  );
  const deliveredNoteIds = useMemo(
    () => new Set(
      userInteractionsFromTimeline(displaySource.executionTimeline)
        .filter(interaction => interaction.kind === 'guidance' && interaction.status !== 'waiting')
        .map(interaction => interaction.id),
    ),
    [displaySource.executionTimeline, displaySource.executionTimeline.length],
  );
  const retainedApprovals = useRef(selectedAgent?.approvalRequests ?? []);
  const retainedTokenConnect = useRef(selectedAgent?.tokenConnectRequest);
  const retainedCheckpoint = useRef(selectedAgent?.currentCheckpoint);
  const retainedInlineCheckpoint = useRef(selectedAgent?.inlineCheckpoint);
  const retainedInteractiveAgentId = useRef(selectedAgent?.agentTaskId);
  const retainedRememberApprovalChoice = useRef(selectedAgent?.rememberApprovalChoice ?? false);
  if (approvalVisible) retainedApprovals.current = selectedAgent?.approvalRequests ?? [];
  if (tokenConnectVisible) retainedTokenConnect.current = selectedAgent?.tokenConnectRequest;
  if (checkpointVisible) retainedCheckpoint.current = selectedAgent?.currentCheckpoint;
  if (inlineCheckpointVisible) retainedInlineCheckpoint.current = selectedAgent?.inlineCheckpoint;
  if (selectedAgent?.agentTaskId) retainedInteractiveAgentId.current = selectedAgent.agentTaskId;
  if (approvalVisible) retainedRememberApprovalChoice.current = selectedAgent?.rememberApprovalChoice ?? false;
  const selectedArtifactId = selectedDetailOwnerId === displaySource.agentTaskId
    ? selectedDetail?.artifact?.artifactId
    : undefined;

  const openTray = useCallback((mode: 'overview' | 'detail' | 'preview', artifactId?: string) => {
    setShowRunOverview(mode === 'overview');
    setArtifactPreviewId(mode === 'preview' ? artifactId : undefined);
    onDetailTrayModeChange(mode);
    onOpenDetailTray(mode);
  }, [onDetailTrayModeChange, onOpenDetailTray]);

  const closeTray = useCallback(() => {
    onCloseDetailTray();
  }, [onCloseDetailTray]);

  useEffect(() => {
    if (!validationRunRequest) return;
    const requestedRunId = validationRunRequest.runId;
    if (requestedRunId && !runs.some(run => run.id === requestedRunId)) return;

    if (requestedRunId && focusedRun.id !== requestedRunId) {
      setFocusedRunId(requestedRunId);
      setArtifactPreviewId(undefined);
      openTray('overview');
      return;
    }

    if (!showRunOverview || !detailTrayOpen) {
      setArtifactPreviewId(undefined);
      openTray('overview');
      return;
    }

    if (
      !isPreviewAvailabilityResolved
      || previewAvailabilityRunId !== focusedRun.id
      || lastReportedValidationRequestId.current === validationRunRequest.requestId
    ) {
      return;
    }

    reportValidationRunFocused({
      requestId: validationRunRequest.requestId,
      rootTaskId: chainKey,
      runId: focusedRun.id,
      requestText: focusedRun.requestText,
      resultText: focusedRun.resultText,
      documentPaths: focusedRun.structuredFiles.map(file => file.path),
      artifactIds: artifacts.all.map(artifact => artifact.artifactId),
      previewArtifactId: previewArtifact?.artifactId ?? null,
      isOverviewOpen: showRunOverview && detailTrayOpen,
    });
    lastReportedValidationRequestId.current = validationRunRequest.requestId;
  }, [
    artifacts.all,
    detailTrayOpen,
    displaySource.agentTaskId,
    displaySource.rootTaskId,
    focusedRun,
    isPreviewAvailabilityResolved,
    openTray,
    previewArtifact?.artifactId,
    previewAvailabilityRunId,
    runs,
    showRunOverview,
    validationRunRequest,
  ]);

  useEffect(() => {
    if (!validationManagedHistoryRestoreRequestId) return;
    const managedHistoryArtifact = previewArtifacts.find(
      artifact => artifact.displayName === 'managed-history-fixture.txt',
    );
    if (!managedHistoryArtifact || previewArtifact?.artifactId === managedHistoryArtifact.artifactId) return;
    openTray('preview', managedHistoryArtifact.artifactId);
  }, [
    openTray,
    previewArtifact?.artifactId,
    previewArtifacts,
    validationManagedHistoryRestoreRequestId,
  ]);

  const handleTrayTransitionEnd = useCallback((event: TransitionEvent<HTMLElement>) => {
    trayPresence.completeTransition(event);
    if (trayPresence.phase !== 'exiting' || event.target !== event.currentTarget) return;
    setArtifactPreviewId(undefined);
    setShowRunOverview(false);
  }, [trayPresence]);

  useEffect(() => {
    setFocusedRunId(undefined);
    setLocationRunId(undefined);
    setPeekedRunIds([]);
    setNavigationRequest(null);
    setPendingDocumentRunId(undefined);
    setArtifactPreviewId(undefined);
    setShowRunOverview(true);
    seenReviewFingerprints.current = new Map();
    dismissedReviewFingerprints.current = new Map();
    hasReviewBaseline.current = false;
  }, [displaySource.agentTaskId]);

  // A follow-up keeps the root agentTaskId and only swaps currentTurnTaskId, so the reset above never fires for a new turn.
  const currentTurnRunId = displaySource.currentTurnTaskId || displaySource.agentTaskId;
  useEffect(() => {
    setFocusedRunId(undefined);
    setLocationRunId(undefined);
    setPeekedRunIds([]);
  }, [currentTurnRunId]);

  useEffect(() => {
    setArtifactPreviewId(undefined);
    setAvailablePreviewPaths(new Set());
    setIsPreviewAvailabilityResolved(false);
    setPreviewAvailabilityRunId(undefined);
    hasReviewBaseline.current = false;
  }, [focusedRun.id]);

  useEffect(() => {
    const runId = focusedRun.id;
    const candidatePaths = artifacts.all
      .filter(canProbeLiveArtifactPreview)
      .map(artifact => artifact.localPath);
    let isCurrent = true;

    void checkFilePreviewAvailability(candidatePaths)
      .then(availablePaths => {
        if (!isCurrent) return;
        setAvailablePreviewPaths(availablePaths);
        setIsPreviewAvailabilityResolved(true);
        setPreviewAvailabilityRunId(runId);
      })
      .catch(() => {
        if (!isCurrent) return;
        setAvailablePreviewPaths(new Set());
        setIsPreviewAvailabilityResolved(true);
        setPreviewAvailabilityRunId(runId);
      });

    return () => {
      isCurrent = false;
    };
  }, [artifacts.all, focusedRun.id]);

  useEffect(() => {
    if (!isPreviewAvailabilityResolved || previewAvailabilityRunId !== focusedRun.id) return;
    if (!hasReviewBaseline.current) {
      recordArtifactReviewFingerprints(previewArtifactGroups.produced, seenReviewFingerprints.current);
      hasReviewBaseline.current = true;
      return;
    }
    const autoOpenArtifactId = selectArtifactForAutoOpen(
      previewArtifactGroups.produced,
      seenReviewFingerprints.current,
      dismissedReviewFingerprints.current,
    );
    if (!autoOpenArtifactId) return;
    openTray('preview', autoOpenArtifactId);
  }, [
    focusedRun.id,
    isPreviewAvailabilityResolved,
    openTray,
    previewArtifactGroups.produced,
    previewAvailabilityRunId,
  ]);

  useEffect(() => {
    if (!pendingDocumentRunId || focusedRun.id !== pendingDocumentRunId) return;
    if (!isPreviewAvailabilityResolved || previewAvailabilityRunId !== focusedRun.id) return;
    setPendingDocumentRunId(undefined);
    if (previewArtifactGroups.produced.length === 1) {
      openTray('preview', previewArtifactGroups.produced[0].artifactId);
    }
  }, [
    focusedRun.id,
    isPreviewAvailabilityResolved,
    openTray,
    pendingDocumentRunId,
    previewArtifactGroups.produced,
    previewAvailabilityRunId,
  ]);

  useEffect(() => {
    setShowRunOverview(false);
  }, [selectedDetail?.id, selectedDetailOwnerId]);

  useEffect(() => {
    if (!selectedArtifactId || !previewArtifacts.some(artifact => artifact.artifactId === selectedArtifactId)) return;
    openTray('preview', selectedArtifactId);
  }, [openTray, previewArtifacts, selectedArtifactId]);

  useEffect(() => {
    if (artifactPreviewId && !previewArtifact) setArtifactPreviewId(undefined);
  }, [artifactPreviewId, previewArtifact]);

  const handlePreviewArtifact = (artifactId: string) => {
    openTray('preview', artifactId);
  };

  const isRunOverviewVisible = detailTrayOpen && showRunOverview;
  const mapLocationRunId = locationRunId && runs.some(run => run.id === locationRunId)
    ? locationRunId
    : focusedRun.id;

  const handleLocationChange = (runId: string) => {
    setLocationRunId(runId);
    // Preview and step-detail modes are tied to the focused run, so scrolling must not swap them out.
    const isTrayShowingOverview = !previewArtifact && (showRunOverview || !selectedDetail);
    if (!detailTrayOpen || isTrayShowingOverview) setFocusedRunId(runId);
  };

  const navigateToRun = (runId: string, target: RunNavigationTarget, flash = true) => {
    navigationNonceRef.current += 1;
    setNavigationRequest({ nonce: navigationNonceRef.current, runId, target, flash });
    setLocationRunId(runId);
    setFocusedRunId(runId);
    setPeekedRunIds([]);
  };

  // A sidebar search result opens its chain at the first turn that matched, once per selection.
  const publishedSearchFocus = useSearchFocus();
  const searchFocus = publishedSearchFocus
    && publishedSearchFocus.scopeId === chainKey
    ? publishedSearchFocus
    : null;
  const firstMatchedRunId = searchFocus?.matchedIds.find(id => runs.some(run => run.id === id));
  const jumpedForSearchNonceRef = useRef(0);
  useEffect(() => {
    if (!searchFocus || !firstMatchedRunId || jumpedForSearchNonceRef.current === searchFocus.nonce) return;
    jumpedForSearchNonceRef.current = searchFocus.nonce;
    // The matched turn card draws its own search flash, so the navigation ring is skipped.
    navigateToRun(firstMatchedRunId, { kind: 'run' }, false);
    // navigateToRun only sets state from refs, and the jump must run exactly once per published focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchFocus, firstMatchedRunId]);

  const handleTogglePeekRun = (runId: string) => {
    setPeekedRunIds(current => (current.includes(runId)
      ? current.filter(id => id !== runId)
      : [...current, runId]));
  };

  const handleOpenRunDocuments = (runId: string) => {
    navigateToRun(runId, { kind: 'run' });
    setPendingDocumentRunId(runId);
  };

  const handleJumpToLatestRun = () => {
    navigateToRun(currentTurnRunId, { kind: 'latest' });
  };

  const handleFocusRunFromContent = (runId: string) => {
    if (isRunOverviewVisible && focusedRun.id === runId) {
      closeTray();
      return;
    }
    setFocusedRunId(runId);
    setLocationRunId(runId);
    openTray('overview');
  };

  const handleOpenRunOverview = () => {
    openTray('overview');
  };

  const handleCloseRunPanel = () => {
    closeTray();
  };

  // Decisions in the page and in the checklist window send through the same path: a note to the running turn, otherwise a follow-up turn.
  const deliverDecisions = (text: string, itemIds: string[]) => deliverDecisionMessage({
    text,
    itemIds,
    rootId: chainKey,
    agentTaskId: displaySource.agentTaskId,
    displaySource: !selectedAgent ? displaySource : undefined,
  });

  return (
    <ModalHostContext.Provider value={modalHost}>
    <div className={`agent-detail-layout ${detailTrayOpen ? 'tray-open' : ''}`}>
      <div className="content-area" data-host-resize-region="" ref={setModalHost}>
        <ResultContent
          agentTask={displaySource}
          onRetry={onRetry}
          onContinue={onContinue}
          selectedDetailId={selectedDetailId}
          selectedDetailOwnerId={selectedDetailOwnerId}
          onSelectDetail={onSelectDetail}
          focusedRunId={isRunOverviewVisible ? focusedRun.id : null}
          onFocusRun={handleFocusRunFromContent}
          navigationRequest={navigationRequest}
          onLocationChange={handleLocationChange}
          suppressOpenAtLatest={Boolean(firstMatchedRunId)}
          searchFocus={searchFocus}
          afterResult={(
            <>
              <InlinePromptDock
                visible={promptsInline && approvalVisible}
                promptKey={retainedApprovals.current.map(approval => approval.approval_id).join('|')}
                label="Approval needed"
              >
                {retainedApprovals.current.length > 0 && retainedInteractiveAgentId.current && (
                  <ApprovalSetOverlay
                    agentTaskId={retainedInteractiveAgentId.current}
                    approvals={retainedApprovals.current}
                    rememberChoice={retainedRememberApprovalChoice.current}
                    onStopTask={onCancelRunning}
                    isStopping={isCanceling}
                    presentation="inline"
                    onChangePresentation={moveApprovalsToPresentation}
                  />
                )}
              </InlinePromptDock>
              <InlinePromptDock
                visible={promptsInline && checkpointVisible}
                promptKey={retainedCheckpoint.current?.checkpoint_id ?? ''}
                label="Question from Basil"
              >
                {retainedCheckpoint.current && retainedInteractiveAgentId.current && (
                  <CheckpointFlow
                    agentTaskId={retainedInteractiveAgentId.current}
                    checkpoint={retainedCheckpoint.current}
                    mode="inline"
                    onChangePresentation={() => moveApprovalsToPresentation('popup')}
                  />
                )}
              </InlinePromptDock>
            </>
          )}
        />
        {/* Under the activity card, outside the scrolling body, so it stays where the reader's eyes already are instead of following however much the latest request and result happen to take. */}
        <DecisionsDock rootTaskId={checklistRootId} deliverDecisions={deliverDecisions} />
        {inlineCheckpointPresence.shouldRender && retainedInlineCheckpoint.current && retainedInteractiveAgentId.current && (
          <div
            className="checkpoint-presence-region checkpoint-presence-region--inline"
            ref={inlineCheckpointPresence.regionRef}
            data-presence-phase={inlineCheckpointPresence.phase}
            aria-hidden={inlineCheckpointPresence.phase === 'exiting'}
            inert={inlineCheckpointPresence.phase === 'exiting' ? '' : undefined}
            onTransitionEnd={inlineCheckpointPresence.completeTransition}
            style={{ flexShrink: 0, padding: '0 var(--padding-l)' }}
          >
            <CheckpointFlow agentTaskId={retainedInteractiveAgentId.current} checkpoint={retainedInlineCheckpoint.current} mode="inline" />
          </div>
        )}
        <BackgroundJobsTray rootTaskId={checklistRootId} />
        {followUpPresence.shouldRender && (
          <div
            className="text-followup-presence-region"
            ref={followUpPresence.regionRef}
            data-presence-phase={followUpPresence.phase}
            aria-hidden={followUpPresence.phase === 'exiting'}
            inert={followUpPresence.phase === 'exiting' ? '' : undefined}
            onTransitionEnd={followUpPresence.completeTransition}
            style={{ flexShrink: 0, padding: '0 var(--padding-l)', paddingBottom: 'var(--padding-s)' }}
          >
            <CollapsibleRegion expanded={!listeningForFollowUp}>
              <TextFollowUp
                agentTaskId={displaySource.agentTaskId}
                rootTaskId={chainKey}
                displaySource={!selectedAgent ? displaySource : undefined}
                onCancel={onCancelTextFollowUp}
                isProcessing={isProcessing}
                exiting={followUpPresence.phase === 'exiting'}
                alwaysVisible={!textFollowUpMode}
                onStartVoiceFollowUp={onStartVoiceFollowUp}
              />
            </CollapsibleRegion>
          </div>
        )}
        {runControlPresence.shouldRender && (
          <div
            className="text-followup-presence-region"
            ref={runControlPresence.regionRef}
            data-presence-phase={runControlPresence.phase}
            aria-hidden={runControlPresence.phase === 'exiting'}
            inert={runControlPresence.phase === 'exiting' ? '' : undefined}
            onTransitionEnd={runControlPresence.completeTransition}
            style={{ flexShrink: 0, padding: '0 var(--padding-l)', paddingBottom: 'var(--padding-s)' }}
          >
            <CollapsibleRegion expanded={!listeningForFollowUp}>
              <RunControlComposer
                key={runControlTurnId}
                turnTaskId={runControlTurnId}
                rootTaskId={chainKey}
                mode={retainedRunControlMode.current}
                awaitingCheckpoint={awaitingNoteCheckpoint}
                deliveredNoteIds={deliveredNoteIds}
                connectionLost={connectionLost}
                onCancelRunning={onCancelRunning}
                isCanceling={isCanceling}
              />
            </CollapsibleRegion>
          </div>
        )}
        {skippedCheckpoint && selectedAgent && (
          <div style={{ flexShrink: 0, padding: '0 var(--padding-l)', paddingBottom: 'var(--padding-s)' }}>
            <CheckpointReopenCard agentTaskId={selectedAgent.agentTaskId} checkpoint={skippedCheckpoint} />
          </div>
        )}
        {questionRecovery && selectedAgent && (
          <div style={{ flexShrink: 0, padding: '0 var(--padding-l)', paddingBottom: 'var(--padding-s)' }}>
            <CheckpointRecoveryCard
              agentTaskId={selectedAgent.agentTaskId}
              prompt={questionRecovery === 'status' ? undefined : questionRecovery.prompt}
              questionKey={questionRecovery === 'status' ? 'status' : questionRecovery.id}
            />
          </div>
        )}
        {capturePresence.shouldRender && retainedCaptureState.current && (
          <div
            className={`inline-capture-region text-followup-presence-region${followUpPresence.shouldRender || runControlPresence.shouldRender || (skippedCheckpoint && selectedAgent) || (questionRecovery && selectedAgent) ? ' inline-capture-region--after-region' : ''}`}
            ref={capturePresence.regionRef}
            data-presence-phase={capturePresence.phase}
            aria-hidden={capturePresence.phase === 'exiting'}
            inert={capturePresence.phase === 'exiting' ? '' : undefined}
            onTransitionEnd={capturePresence.completeTransition}
          >
            <InlineCapture captureState={retainedCaptureState.current} />
          </div>
        )}
        <ChecklistWindow
          rootTaskId={checklistRootId}
          yielding={(!promptsInline && approvalPresence.shouldRender) || tokenConnectPresence.shouldRender || (!promptsInline && checkpointPresence.shouldRender)}
          onNavigateRun={runId => navigateToRun(runId, { kind: 'run' })}
          deliverDecisions={deliverDecisions}
        />
        {!promptsInline && approvalPresence.shouldRender && retainedApprovals.current.length > 0 && retainedInteractiveAgentId.current && (
          <div
            className="approval-presence-region"
            ref={approvalPresence.regionRef}
            data-presence-phase={approvalPresence.phase}
            aria-hidden={approvalPresence.phase === 'exiting'}
            inert={approvalPresence.phase === 'exiting' ? '' : undefined}
            onTransitionEnd={approvalPresence.completeTransition}
          >
            <ApprovalSetOverlay
              agentTaskId={retainedInteractiveAgentId.current}
              approvals={retainedApprovals.current}
              rememberChoice={retainedRememberApprovalChoice.current}
              onStopTask={onCancelRunning}
              isStopping={isCanceling}
              presentation="popup"
              onChangePresentation={moveApprovalsToPresentation}
            />
          </div>
        )}
        {tokenConnectPresence.shouldRender && retainedTokenConnect.current && retainedInteractiveAgentId.current && (
          <div
            className="approval-presence-region"
            ref={tokenConnectPresence.regionRef}
            data-presence-phase={tokenConnectPresence.phase}
            aria-hidden={tokenConnectPresence.phase === 'exiting'}
            inert={tokenConnectPresence.phase === 'exiting' ? '' : undefined}
            onTransitionEnd={tokenConnectPresence.completeTransition}
          >
            <ConnectionTokenOverlay
              agentTaskId={retainedInteractiveAgentId.current}
              request={retainedTokenConnect.current}
            />
          </div>
        )}
        {!promptsInline && checkpointPresence.shouldRender && retainedCheckpoint.current && retainedInteractiveAgentId.current && (
          <div
            className="checkpoint-presence-region checkpoint-presence-region--overlay"
            ref={checkpointPresence.regionRef}
            data-presence-phase={checkpointPresence.phase}
            aria-hidden={checkpointPresence.phase === 'exiting'}
            inert={checkpointPresence.phase === 'exiting' ? '' : undefined}
            onTransitionEnd={checkpointPresence.completeTransition}
          >
            <CheckpointFlow
              agentTaskId={retainedInteractiveAgentId.current}
              checkpoint={retainedCheckpoint.current}
              mode="overlay"
              onChangePresentation={() => moveApprovalsToPresentation('inline')}
            />
          </div>
        )}
      </div>
      <ExecutionDetailTray
        isOpen={trayPresence.shouldRender}
        presencePhase={trayPresence.phase}
        onPresenceTransitionEnd={handleTrayTransitionEnd}
        trayWidth={detailTrayWidth}
        onTrayWidthChange={onDetailTrayWidthChange}
        onResizingChange={onDetailTrayResizingChange}
        detail={showRunOverview ? undefined : selectedDetail}
        followLatest={followLatestDetail}
        hasNewerDetail={hasNewerDetail}
        onClose={onCloseDetailTray}
        onJumpToLatest={onJumpToLatestDetail}
        artifacts={previewArtifactGroups}
        timeline={displaySource.executionTimeline}
        runPresentation={runPresentation}
        overviewPresentation={runOverview}
        isProcessing={isProcessing}
        terminalStatus={displaySource.status}
        agentTaskId={focusedRun.id}
        rootTaskId={chainKey}
        focusedRunId={focusedRun.id}
        previewArtifact={previewArtifact}
        isPreviewArtifactFileAvailable={isPreviewArtifactFileAvailable}
        onPreviewArtifact={handlePreviewArtifact}
        runs={runs}
        currentRunId={currentTurnRunId}
        locationRunId={mapLocationRunId}
        peekedRunIds={peekedRunIds}
        onNavigateRun={navigateToRun}
        onTogglePeekRun={handleTogglePeekRun}
        onOpenRunDocuments={handleOpenRunDocuments}
        onJumpToLatestRun={handleJumpToLatestRun}
        onClosePreview={() => {
          if (previewArtifact) {
            dismissedReviewFingerprints.current.set(
              previewArtifact.artifactId,
              artifactReviewFingerprint(previewArtifact),
            );
          }
          openTray('overview');
        }}
        onCloseRunPanel={handleCloseRunPanel}
      />
      {/* The rail is always the rightmost element, including beside an open document while the run is still working, so the status strip stays on the window edge and the document sits between it and the main area. */}
      {railPresence.shouldRender && (
        <div
          className="agent-run-rail-presence"
          ref={railPresence.regionRef}
          data-presence-phase={railPresence.phase}
          aria-hidden={railPresence.phase !== 'present'}
          onTransitionEnd={railPresence.completeTransition}
        >
          <AgentRunRail
            overview={runOverview}
            artifactCount={previewArtifactGroups.produced.length}
            runId={focusedRun.id}
            isProcessing={focusedRun.isProcessing}
            onExpand={handleOpenRunOverview}
            runs={runs}
            locationRunId={mapLocationRunId}
            onNavigateRun={runId => navigateToRun(runId, { kind: 'run' })}
            checklistRootId={checklistRootId}
          />
        </div>
      )}
    </div>
    </ModalHostContext.Provider>
  );
}
