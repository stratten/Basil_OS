import type { DisplayableAgentTask, StepDetailEntry } from '../../types';
import MarkdownRenderer from '../MarkdownRenderer';
import { useState, useMemo, useRef, useEffect, useCallback, useLayoutEffect, type ReactNode } from 'react';
import { ResultCard } from './ResultCard';
import ExecutionDisclosureChevron from '@shared/disclosure/ExecutionDisclosureChevron';
import { ProgressStepsSection } from './ExecutionTimeline';
import { FilesDisplay, ReferencePathsList } from './ResultAttachments';
import { HistoryTurnBlock } from './HistoryTurnBlock';
import { ThinkingSection } from './ThinkingSections';
import { InteractionExchanges } from '../interaction/InteractionExchange';
import CurrentTurnWork from '../interaction/CurrentTurnWork';
import { userInteractionsFromTimeline } from '../interaction/userInteractions';
import { hasVisibleActivity } from './activityDockPresentation';
import {
  formatBulletPoints,
  isUserFacingResponseStreaming,
  normalizeResultForPresentation,
  parseResult,
  resultDeliveredTimestamp,
  splitRunDetails,
} from './resultContentUtils';
import { RunDetailsDisclosure } from './RunDetailsDisclosure';
import RequestDisplay from '../request/RequestDisplay';
import { cancelPendingFollowUps, checkFollowUpNow, saveAgentTaskAsSkill, submitAgentTaskFeedback } from '../../services/api';
import { DelegatedProviderReportCards } from '../artifacts/DelegatedProviderReportCards';
import PresenceRegion from '@shared/motion/PresenceRegion';
import { usePacedLiveText } from '@shared/motion/usePacedLiveText';
import { TurnLabel } from './TurnLabel';
import { ResultFooter } from './ResultFooter';
import StandingRuleTurnCallout from '../rules/StandingRuleTurnCallout';
import { resolveTurnStatus } from './turnPresentation';
import { agentTaskRunLabelsForTask } from '../run/agentTaskRunFocus';
import { RunStatusCard } from '../run/RunStatusCard';
import { FollowUpWaitingNotice } from '../run/FollowUpWaitingNotice';
import { refreshPendingFollowUps, usePendingFollowUps } from '../../store/pendingFollowUps';
import { useAgentWait } from '../../store/agentWaits';
import { SuggestedFollowUps } from '../followUp/SuggestedFollowUps';
import { hasContentBelowFold, isAtBottom, readingEarlierAfterScroll } from '../liveScrollFollow';
import { deriveRunPhase, isActivityInCard, showsRunStatusCard } from '../run/runPhase';
import { firstVisibleRunId, prefersReducedMotion, type RunNavigationRequest } from '../run/runNavigation';
import { useRunNavigationScroll } from '../run/useRunNavigationScroll';
import { useFollowContentGrowth } from './useFollowContentGrowth';
import { useExpandedTurns } from '../run/useExpandedTurns';
import { publishTurnExpansion } from '../../store/turnExpansionStore';
import { useChainExpansionMode } from '../../app/display/chainExpansionPreference';
import type { SearchFocus } from '@shared/search/searchFocusStore';
import { useSearchHighlight } from '@shared/search/useSearchHighlight';
import { FindBar } from '@shared/find/FindBar';
import { useFindScope } from '@shared/find/findScopes';
import { useDomFind } from '@shared/find/useDomFind';
import { useFindQuery } from '@shared/find/useFind';
import { Chevron } from '@shared/icons/Chevron';
import { revealedTurnIdsForFind } from './findTurnText';

interface Props {
  agentTask: DisplayableAgentTask;
  onRetry: (modelId?: string) => void;
  onContinue: () => void;
  selectedDetailId?: string | null;
  selectedDetailOwnerId?: string | null;
  onSelectDetail?: (ownerTaskId: string, detail: StepDetailEntry, isLatest: boolean) => void;
  focusedRunId?: string | null;
  onFocusRun?: (runId: string) => void;
  navigationRequest?: RunNavigationRequest | null;
  onLocationChange?: (runId: string) => void;
  /** Set while the window is about to jump to a specific turn itself (for example a search result), so it does not first open at the latest turn. */
  suppressOpenAtLatest?: boolean;
  /** The words and turns of a sidebar search result, painted as highlights inside the matching open turns. */
  searchFocus?: SearchFocus | null;
  /** Content that belongs to the request itself but is not part of any turn, such as the decisions Basil is waiting on. It sits at the end of the scrolling body, after the latest turn, so it is read and answered as part of the request. */
  afterResult?: ReactNode;
}

type ResultActionMessage = {
  kind: 'info' | 'success' | 'error';
  text: string;
};

export default function ResultContent({
  agentTask,
  onRetry,
  onContinue,
  selectedDetailId,
  selectedDetailOwnerId,
  onSelectDetail,
  focusedRunId,
  onFocusRun,
  navigationRequest,
  onLocationChange,
  suppressOpenAtLatest = false,
  searchFocus = null,
  afterResult,
}: Props) {
  const hasTurnChain = agentTask.agentTaskHistory.length > 0;
  const currentRunId = agentTask.currentTurnTaskId || agentTask.agentTaskId;
  const runLabels = agentTaskRunLabelsForTask(agentTask);
  const presentationResult = useMemo(
    () => normalizeResultForPresentation(agentTask.result, agentTask.outcome),
    [agentTask.outcome, agentTask.result],
  );
  const parsed = useMemo(() => parseResult(presentationResult), [presentationResult]);
  const runDetails = useMemo(() => splitRunDetails(parsed.userSummary), [parsed.userSummary]);
  const hasTechnicalSteps = parsed.technicalSteps.length > 0;
  const [skillPreview, setSkillPreview] = useState<{ title: string; body: string; when_to_use: string; triggers: string[] } | null>(null);
  const [isSkillSaving, setIsSkillSaving] = useState(false);
  const [skillSaveMessage, setSkillSaveMessage] = useState<ResultActionMessage | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<ResultActionMessage | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const userIsReadingEarlierRef = useRef(false);
  // True from the moment a task is opened until the reader touches the scroll area: the view stays on the end of the task however its content settles.
  const landingPinnedRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const [hasUnreadLiveContent, setHasUnreadLiveContent] = useState(false);
  const isProcessing =
    agentTask.status === 'processing' ||
    agentTask.status === 'routing' ||
    agentTask.status === 'capturing';
  const latestThinkingSegmentText = agentTask.thinkingSegments[agentTask.thinkingSegments.length - 1]?.text;

  // A run that is waiting on the reader (an approval, a question) is as live as one that is working: what it just added is what the reader is there to see. Only a settled, paused, or canceled run stops following.
  const isLive = isProcessing || agentTask.status === 'awaitingInput';
  const isLiveRef = useRef(isLive);
  isLiveRef.current = isLive;

  // Declared before the follow effect below, because effects run in order and a task opened from another one must not inherit the other's "reading earlier" state when it decides whether to follow.
  useEffect(() => {
    setSkillPreview(null);
    setSkillSaveMessage(null);
    setIsSkillSaving(false);
    userIsReadingEarlierRef.current = false;
    setHasUnreadLiveContent(false);
  }, [agentTask.agentTaskId]);

  useEffect(() => {
    if (!isLive || !scrollRef.current) return;
    if (!userIsReadingEarlierRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      lastScrollTopRef.current = scrollRef.current.scrollTop;
      return;
    }
    // Jump to latest is only for content that is really out of sight. If everything already fits, or the reader is back at the end, there is nothing to jump to.
    if (!hasContentBelowFold(scrollRef.current)) {
      userIsReadingEarlierRef.current = false;
      setHasUnreadLiveContent(false);
      return;
    }
    setHasUnreadLiveContent(true);
  }, [
    agentTask.agentTaskId,
    agentTask.thinking,
    agentTask.result,
    agentTask.currentStep,
    agentTask.status,
    agentTask.thinkingSegments.length,
    latestThinkingSegmentText,
    agentTask.executionTimeline.length,
    agentTask.progressSteps.length,
    isLive,
  ]);

  // What the effect above reaches is only what has been laid out by then. A card that animates open or a turn still loading keeps growing, and this follows it to the end while the reader has not scrolled away.
  const shouldFollowLiveContent = useCallback(
    () => (isLiveRef.current || landingPinnedRef.current) && !userIsReadingEarlierRef.current,
    [],
  );
  const recordPinnedScrollTop = useCallback((scrollTop: number) => {
    lastScrollTopRef.current = scrollTop;
  }, []);
  useFollowContentGrowth({ scrollRef, shouldFollow: shouldFollowLiveContent, onPinned: recordPinnedScrollTop });

  const hasThinkingSegments = agentTask.thinkingSegments.length > 0;
  const phase = deriveRunPhase(agentTask);
  const runEnded = phase.kind === 'settled' || phase.kind === 'canceled' || phase.kind === 'verifying';
  const userInteractions = useMemo(
    () => userInteractionsFromTimeline(agentTask.executionTimeline, { runEnded }),
    [agentTask.executionTimeline, runEnded],
  );
  const hasResult = Boolean(agentTask.result);
  const responseIsStreaming = isUserFacingResponseStreaming(
    agentTask.isStreaming,
    agentTask.result,
  );
  // The narrative is revealed at a steady pace so a large block, or a burst after a stall, does not appear all at once.
  const narrativeMarkdown = useMemo(() => formatBulletPoints(runDetails.narrative), [runDetails.narrative]);
  const pacedNarrative = usePacedLiveText(currentRunId, narrativeMarkdown, phase.isBusy || agentTask.isStreaming);
  useEffect(() => {
    if (!pacedNarrative.isRevealing || !scrollRef.current || userIsReadingEarlierRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [pacedNarrative.text.length, pacedNarrative.isRevealing]);
  const resultIsProvisional = phase.kind === 'verifying';
  const resultIsPartial = phase.kind === 'canceled' || (phase.kind === 'settled' && phase.outcome !== 'success');
  const canSaveAsSkill = agentTask.status === 'completed' && !agentTask.isStreaming && hasResult && phase.kind === 'settled';
  const hasActivity = hasVisibleActivity(
    agentTask.executionTimeline,
    agentTask.progressSteps,
  );
  const activityInCard = isActivityInCard(phase);
  const showInlineCompletedActivity = hasActivity && !activityInCard;
  const showStatusCard = activityInCard || showsRunStatusCard(phase);
  const pendingFollowUps = usePendingFollowUps();
  const nextFollowUpAt = phase.kind === 'working' || phase.kind === 'awaiting'
    ? undefined
    : pendingFollowUps[agentTask.rootTaskId || agentTask.agentTaskId] ?? pendingFollowUps[agentTask.agentTaskId];
  // The pending map is keyed by whichever id the chain was scheduled under, so cancel under the key that actually matched.
  const followUpRootId = pendingFollowUps[agentTask.rootTaskId || agentTask.agentTaskId] !== undefined
    ? (agentTask.rootTaskId || agentTask.agentTaskId)
    : agentTask.agentTaskId;
  const onStopScheduledChecks = useCallback(async () => {
    await cancelPendingFollowUps(followUpRootId);
    await refreshPendingFollowUps();
  }, [followUpRootId]);
  const onCheckScheduledNow = useCallback(async () => {
    await checkFollowUpNow(followUpRootId);
    await refreshPendingFollowUps();
  }, [followUpRootId]);
  const agentWait = useAgentWait(phase.kind === 'working' || phase.kind === 'awaiting' ? agentTask.agentTaskId : undefined);
  const onJumpToLatestContent = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    userIsReadingEarlierRef.current = false;
    setHasUnreadLiveContent(false);
    if (prefersReducedMotion()) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, []);
  const priorRunIds = useMemo(
    () => agentTask.agentTaskHistory.map(item => item.id),
    [agentTask.agentTaskHistory],
  );
  const expansionMode = useChainExpansionMode();
  // A new turn closes the oldest of the turns open by default, unless the reader can see it or something after it.
  const getFirstVisibleRunId = useCallback(() => (scrollRef.current ? firstVisibleRunId(scrollRef.current) : null), []);
  const { expandedIds, toggleTurn, revealRun, expandAll, collapseAll } = useExpandedTurns(expansionMode, priorRunIds, getFirstVisibleRunId);
  // Earlier turns are memoized, so what they call back is passed with one identity for the life of the view and reaches the latest handler through a ref.
  const turnHandlersRef = useRef({ onSelectDetail, onFocusRun });
  useLayoutEffect(() => {
    turnHandlersRef.current = { onSelectDetail, onFocusRun };
  });
  const selectEarlierTurnDetail = useCallback(
    (ownerTaskId: string, detail: StepDetailEntry, isLatest: boolean) => turnHandlersRef.current.onSelectDetail?.(ownerTaskId, detail, isLatest),
    [],
  );
  const focusEarlierTurn = useCallback((runId: string) => turnHandlersRef.current.onFocusRun?.(runId), []);
  // Expand all and collapse all are drawn by the run rail, so the open turns are published for it to read, and withdrawn when this view leaves.
  const priorTurnCount = priorRunIds.length;
  const expandedTurnCount = expandedIds.length;
  useEffect(() => {
    publishTurnExpansion({ mode: expansionMode, priorTurnCount, expandedCount: expandedTurnCount, onExpandAll: expandAll, onCollapseAll: collapseAll });
  }, [expansionMode, priorTurnCount, expandedTurnCount, expandAll, collapseAll]);
  useEffect(() => () => publishTurnExpansion(null), []);
  useSearchHighlight(scrollRef, searchFocus, { ownerAttribute: 'data-run-content', fallbackOwnerId: currentRunId }, expandedIds.join('|'));
  const { isProgrammaticScrollActive, releaseProgrammaticScroll, reportScrollLocation } = useRunNavigationScroll({
    scrollRef,
    currentRunId,
    priorRunIds,
    expandedIds,
    revealRun,
    navigationRequest,
    onLocationChange,
    userIsReadingEarlierRef,
    onJumpToLatestContent,
  });

  // Any task opened from another one, live or finished, lands on the very end of its history, like a conversation, and not at the top of its latest request or result. Its content is still settling when it opens (turns load, cards animate open, text renders), and a scroll event caused by that settling, such as a card above collapsing, must not be mistaken for the reader scrolling away. So the view stays pinned to the end through the growth, until the reader scrolls, touches or types in the area. A search result that opens its own turn is not pinned.
  const openedAtLatestForRef = useRef<string>();
  const chainKey = agentTask.rootTaskId || agentTask.agentTaskId;
  useEffect(() => {
    if (openedAtLatestForRef.current === chainKey) return;
    openedAtLatestForRef.current = chainKey;
    const container = scrollRef.current;
    landingPinnedRef.current = false;
    if (suppressOpenAtLatest || !container) return;
    landingPinnedRef.current = true;
    container.scrollTop = container.scrollHeight;
    lastScrollTopRef.current = container.scrollTop;
  }, [chainKey, suppressOpenAtLatest]);

  const releaseLanding = useCallback(() => {
    landingPinnedRef.current = false;
    releaseProgrammaticScroll();
  }, [releaseProgrammaticScroll]);

  // Command-F opens a find bar over the task. Earlier turns that are folded away are opened while the bar holds a query one of them contains, so the search sees their text.
  const findRegionRef = useRef<HTMLDivElement>(null);
  const { isOpen: isFindOpen, query: findQuery, focusNonce: findFocusNonce, open: openFind, close: closeFind, setQuery: setFindQuery } = useFindQuery();
  const { count: findCount, index: findIndex, next: findNext, previous: findPrevious } = useDomFind({ containerRef: scrollRef, query: findQuery, active: isFindOpen });
  useFindScope({ containerRef: findRegionRef, enabled: true, open: openFind });
  const findRevealedIds = useMemo(
    () => revealedTurnIdsForFind(agentTask.agentTaskHistory, isFindOpen ? findQuery : ''),
    [agentTask.agentTaskHistory, isFindOpen, findQuery],
  );
  // Jumping to a match must not be undone by the view following the live end of the task.
  useEffect(() => {
    if (isFindOpen && findQuery.trim()) releaseLanding();
  }, [isFindOpen, findQuery, findIndex, releaseLanding]);
  // A different task starts with no find bar.
  useEffect(() => {
    closeFind();
  }, [chainKey, closeFind]);

  const handleMainContentScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = isAtBottom(el);
    if (!isProgrammaticScrollActive() && !landingPinnedRef.current) {
      userIsReadingEarlierRef.current = readingEarlierAfterScroll({
        wasReadingEarlier: userIsReadingEarlierRef.current,
        previousScrollTop: lastScrollTopRef.current,
        scrollTop: el.scrollTop,
        atBottom,
      });
    }
    lastScrollTopRef.current = el.scrollTop;
    if (atBottom) {
      setHasUnreadLiveContent(false);
    }
    reportScrollLocation(el, atBottom);
  }, [isProgrammaticScrollActive, reportScrollLocation]);

  const handlePreviewSkill = () => {
    setIsSkillSaving(true);
    setSkillSaveMessage({ kind: 'info', text: 'Generating skill preview...' });
    saveAgentTaskAsSkill(agentTask.agentTaskId, { preview_only: true })
      .then(response => {
        setSkillPreview({
          title: response.title,
          body: response.body,
          when_to_use: response.when_to_use,
          triggers: response.triggers,
        });
        setSkillSaveMessage({ kind: 'success', text: 'Skill preview ready to review.' });
      })
      .catch(error => setSkillSaveMessage({ kind: 'error', text: errorMessageFromUnknown(error) }))
      .finally(() => setIsSkillSaving(false));
  };

  const handleSaveSkill = () => {
    if (!skillPreview) return;
    setIsSkillSaving(true);
    setSkillSaveMessage({ kind: 'info', text: 'Saving skill...' });
    saveAgentTaskAsSkill(agentTask.agentTaskId, {
      title: skillPreview.title,
      body: skillPreview.body,
      when_to_use: skillPreview.when_to_use,
      triggers: skillPreview.triggers,
      preview_only: false,
    })
      .then(response => {
        setSkillSaveMessage({ kind: 'success', text: response.slug ? `Saved skill: ${response.slug}` : 'Saved skill.' });
        setSkillPreview(null);
      })
      .catch(error => setSkillSaveMessage({ kind: 'error', text: errorMessageFromUnknown(error) }))
      .finally(() => setIsSkillSaving(false));
  };

  const handleSubmitFeedback = (rating: -1 | 1) => {
    setFeedbackMessage(null);
    submitAgentTaskFeedback(agentTask.agentTaskId, { user_rating: rating })
      .then(() => setFeedbackMessage({
        kind: 'success',
        text: rating > 0 ? 'Thanks. Basil will prefer workflows like this.' : 'Thanks. Basil will avoid treating this as a reusable pattern.',
      }))
      .catch(error => setFeedbackMessage({ kind: 'error', text: errorMessageFromUnknown(error) }));
  };

  return (
    <div className="result-content-shell" ref={findRegionRef}>
      <div
        className="main-content"
        ref={scrollRef}
        onScroll={handleMainContentScroll}
        onWheel={releaseLanding}
        onTouchMove={releaseLanding}
        onPointerDown={releaseLanding}
        onKeyDown={releaseLanding}
      >
      {agentTask.agentTaskHistory.map((item, index) => {
        const revealsHere = navigationRequest && navigationRequest.runId === item.id && navigationRequest.target.kind === 'interaction'
          ? navigationRequest
          : null;
        return (
          <HistoryTurnBlock
            key={item.id}
            item={item}
            label={runLabels[index]}
            rootTaskId={agentTask.rootTaskId || agentTask.agentTaskId}
            isFocused={focusedRunId === item.id}
            isExpanded={expandedIds.includes(item.id) || findRevealedIds.has(item.id)}
            selectedDetailId={selectedDetailOwnerId === item.id ? selectedDetailId ?? null : null}
            revealNonce={revealsHere?.nonce}
            revealEntryId={revealsHere?.target.kind === 'interaction' ? revealsHere.target.entryId : undefined}
            onFocusRun={onFocusRun ? focusEarlierTurn : undefined}
            onToggleTurn={toggleTurn}
            onSelectDetail={selectEarlierTurnDetail}
          />
        );
      })}

      {hasTurnChain && (
        <TurnLabel
          runId={currentRunId}
          label={runLabels[agentTask.agentTaskHistory.length]}
          status={resolveTurnStatus(agentTask)}
          timestamp={agentTask.timestamp}
          isFocused={focusedRunId === currentRunId}
          onFocusRun={onFocusRun}
        />
      )}

      {agentTask.originalPrompt && (
        <RequestDisplay
          originalPrompt={agentTask.originalPrompt}
          displayPromptMarkdown={agentTask.displayPromptMarkdown}
          originType={hasTurnChain ? agentTask.currentTurnOriginType : agentTask.originType}
          originId={hasTurnChain ? agentTask.currentTurnOriginId : agentTask.originId}
        />
      )}
      {/* A voice turn has no prompt text until its audio is transcribed, but the files attached to it are known as soon as the reply is accepted, so they must not wait for the prompt. */}
      {(agentTask.referencePaths.length > 0 || (agentTask.connectionReferences?.length ?? 0) > 0) && (
        <ReferencePathsList paths={agentTask.referencePaths} connections={agentTask.connectionReferences} />
      )}

      <PresenceRegion visible={Boolean(agentTask.showWorkflowPlan && agentTask.workflowPlan)} className="result-presence-region">
        {agentTask.workflowPlan && <WorkflowPlanSection plan={agentTask.workflowPlan} />}
      </PresenceRegion>

      <PresenceRegion visible={Boolean(hasThinkingSegments || agentTask.thinking || userInteractions.length > 0)} className="result-presence-region">
        {hasThinkingSegments || (userInteractions.length > 0 && !agentTask.thinking) ? (
          <CurrentTurnWork
            segments={agentTask.thinkingSegments}
            interactions={userInteractions}
            isLive={isProcessing && !agentTask.thinkingComplete}
            isRunActive={isProcessing}
            collapseForResponse={responseIsStreaming}
            runComplete={phase.kind === 'settled' || phase.kind === 'canceled'}
            folded={hasResult || phase.kind === 'settled' || phase.kind === 'canceled'}
            reveal={
              navigationRequest && navigationRequest.runId === currentRunId && navigationRequest.target.kind === 'interaction'
                ? { nonce: navigationRequest.nonce, entryId: navigationRequest.target.entryId }
                : null
            }
          />
        ) : agentTask.thinking ? (
          <>
            <InteractionExchanges interactions={userInteractions} />
            <ThinkingSection
              thinking={agentTask.thinking}
              isLive={isProcessing && !agentTask.thinkingComplete}
              defaultExpanded={isProcessing && !agentTask.thinkingComplete}
              collapseForResponse={responseIsStreaming}
            />
          </>
        ) : null}
      </PresenceRegion>

      <PresenceRegion visible={showInlineCompletedActivity} className="result-presence-region">
        <div data-run-section="activity">
          <ProgressStepsSection
            key={`activity-inline-${agentTask.agentTaskId}`}
            presentation="inline"
            steps={agentTask.progressSteps}
            timeline={agentTask.executionTimeline}
            stepDetails={agentTask.stepDetails}
            selectedDetailId={selectedDetailOwnerId === agentTask.agentTaskId ? selectedDetailId : null}
            onSelectDetail={(detail, isLatest) => onSelectDetail?.(agentTask.agentTaskId, detail, isLatest)}
            isProcessing={isProcessing}
          />
        </div>
      </PresenceRegion>

      <PresenceRegion visible={hasResult} className="result-presence-region result-presence-region--response">
        <div>
          {hasTechnicalSteps && agentTask.executionTimeline.length === 0 && agentTask.progressSteps.length === 0 && (
            <ExecutionSteps stepsContent={parsed.technicalSteps} />
          )}

          <ResultCard
            label={resultIsPartial ? 'Partial Result:' : 'Result:'}
            badge={resultIsProvisional ? (
              <span className="result-fallback-badge result-provisional-badge" title="This result is shown while Basil checks it against your request">
                Provisional
              </span>
            ) : undefined}
            copyText={presentationResult}
          >
            <MarkdownRenderer
              content={pacedNarrative.text}
              isStreaming={agentTask.isStreaming}
            />
          </ResultCard>
          {!resultIsProvisional && !agentTask.isStreaming && !pacedNarrative.isRevealing && (
            <ResultFooter
              timestamp={resultDeliveredTimestamp(agentTask.executionTimeline, agentTask.timestamp)}
              modelId={agentTask.modelUsed ?? agentTask.originalModelId}
              reasoningFallbackModelUsed={agentTask.reasoningFallbackModelUsed}
            />
          )}
          <RunDetailsDisclosure
            key={`run-details-${agentTask.currentTurnTaskId || agentTask.agentTaskId}`}
            details={runDetails.details}
          />
          <FilesDisplay
            files={agentTask.structuredFiles}
            resultText={presentationResult}
            taskContext={{ agentTaskId: currentRunId, rootTaskId: agentTask.rootTaskId }}
          />
          <DelegatedProviderReportCards cards={agentTask.delegatedProviderReportCards} />
          {/* The suggestions and the save, good and not-useful buttons share one row: the buttons sit at the right of the first row of suggestions, or directly under the run details when there are none, instead of taking a row of their own. The buttons come first in the markup because they float to the right of the suggestions, and the suggestions can then float on their own at the foot of a long answer while the buttons stay where they are. */}
          <div className="result-follow-up-row">
          {canSaveAsSkill && (
            <div className="result-actions result-actions--feedback">
              <button
                className="action-icon-btn action-icon-btn--save"
                onClick={handlePreviewSkill}
                disabled={isSkillSaving}
                aria-label={isSkillSaving ? 'Generating skill preview' : 'Save as skill'}
                title={isSkillSaving ? 'Generating skill preview...' : 'Save this result as a reusable skill (preview first)'}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6.5 19.5h11v-11l-2-2h-9v13Z" />
                  <path d="M9 19.5v-6h6v6" />
                  <path d="M9 9h5" />
                </svg>
              </button>
              <button className="action-icon-btn action-icon-btn--good" onClick={() => handleSubmitFeedback(1)} aria-label="Good result" title="This result was helpful">
                <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m5 12.5 4.3 4.3L19 7.2" />
                </svg>
              </button>
              <button className="action-icon-btn action-icon-btn--bad" onClick={() => handleSubmitFeedback(-1)} aria-label="Not useful" title="This result wasn't helpful">
                <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M7 7l10 10" />
                  <path d="M17 7 7 17" />
                </svg>
              </button>
            </div>
          )}
          {agentTask.status === 'completed' && !agentTask.isStreaming && !pacedNarrative.isRevealing && phase.kind === 'settled' && phase.outcome === 'success' && (
            <SuggestedFollowUps taskKey={agentTask.rootTaskId || agentTask.agentTaskId} suggestions={agentTask.suggestedFollowUps} />
          )}
          </div>
          <PresenceRegion visible={Boolean(feedbackMessage)} className="result-presence-region">
            {feedbackMessage && <ResultActionMessageView message={feedbackMessage} />}
          </PresenceRegion>
          <PresenceRegion visible={Boolean(skillSaveMessage)} className="result-presence-region">
            {skillSaveMessage && <ResultActionMessageView message={skillSaveMessage} />}
          </PresenceRegion>
          <PresenceRegion visible={Boolean(skillPreview)} className="result-presence-region">
            {skillPreview && (
            <div className="result-container" style={{ marginTop: 'var(--padding-s)' }}>
              <div className="result-header">
                <span className="result-label">Skill Preview:</span>
              </div>
              <input
                value={skillPreview.title}
                onChange={event => setSkillPreview(current => current ? { ...current, title: event.target.value } : current)}
                style={{
                  background: 'var(--background-primary)',
                  border: '0.5px solid var(--separator-color)',
                  borderRadius: 'var(--corner-radius-small)',
                  color: 'var(--text-primary)',
                  marginBottom: 'var(--padding-s)',
                  padding: '8px',
                  width: '100%',
                }}
              />
              <textarea
                value={skillPreview.body}
                onChange={event => setSkillPreview(current => current ? { ...current, body: event.target.value } : current)}
                style={{
                  background: 'var(--background-primary)',
                  border: '0.5px solid var(--separator-color)',
                  borderRadius: 'var(--corner-radius-small)',
                  color: 'var(--text-primary)',
                  minHeight: 220,
                  padding: '8px',
                  resize: 'vertical',
                  width: '100%',
                }}
              />
              <div className="result-actions">
                <button className="action-btn primary" onClick={handleSaveSkill} disabled={isSkillSaving}>
                  Save skill
                </button>
                <button className="action-btn secondary" onClick={() => setSkillPreview(null)} disabled={isSkillSaving}>
                  Cancel
                </button>
              </div>
            </div>
            )}
          </PresenceRegion>
        </div>
      </PresenceRegion>

      <StandingRuleTurnCallout
        rootTaskId={agentTask.rootTaskId || agentTask.agentTaskId}
        agentTaskId={currentRunId}
      />

      {afterResult}
      </div>

      {isFindOpen && (
        <div className="basil-find-overlay">
          <FindBar
            query={findQuery}
            onQueryChange={setFindQuery}
            matchCount={findCount}
            index={findIndex}
            focusNonce={findFocusNonce}
            onNext={findNext}
            onPrevious={findPrevious}
            onClose={closeFind}
            placeholder="Find in this task..."
            label="Find in this task"
          />
        </div>
      )}

      {showStatusCard && (
        <RunStatusCard
          key={`run-status-${agentTask.agentTaskId}`}
          agentTask={agentTask}
          phase={phase}
          showTrail={activityInCard}
          selectedDetailId={selectedDetailOwnerId === agentTask.agentTaskId ? selectedDetailId : null}
          onSelectDetail={(detail, isLatest) => onSelectDetail?.(agentTask.agentTaskId, detail, isLatest)}
          hasUnreadLiveContent={hasUnreadLiveContent}
          onJumpToLatestContent={onJumpToLatestContent}
          onRetry={onRetry}
          onContinue={onContinue}
        />
      )}

      {agentWait
        ? <FollowUpWaitingNotice resumeAtMs={agentWait.resumeAtMs} reason={agentWait.reason} />
        : nextFollowUpAt && <FollowUpWaitingNotice dueAt={nextFollowUpAt} onStopChecking={onStopScheduledChecks} onCheckNow={onCheckScheduledNow} />}
    </div>
  );
}

function ResultActionMessageView({ message }: { message: ResultActionMessage }) {
  return (
    <div className={`result-action-message ${message.kind}`} role={message.kind === 'error' ? 'alert' : 'status'}>
      {message.text}
    </div>
  );
}

function errorMessageFromUnknown(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function ExecutionSteps({ stepsContent }: { stepsContent: string }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div style={{ padding: '0 var(--padding-xs)', marginBottom: 'var(--padding-m)' }}>
      <div
        className="execution-steps-header"
        onClick={() => setExpanded(!expanded)}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="var(--text-tertiary)" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="6" cy="6" r="4.5" />
            <circle cx="11" cy="11" r="3.5" />
            <path d="M6 4v2h2M11 9.5v1.5h1.5" />
          </svg>
          <span style={{
            fontFamily: 'var(--font-family-medium)',
            fontSize: 'var(--font-size-status-small)',
            color: 'var(--text-tertiary)',
          }}>
            Execution Steps
          </span>
        </div>
        <ExecutionDisclosureChevron expanded={expanded} />
      </div>

      {expanded && (
        <div className="execution-steps-body" style={{ maxHeight: 200, overflow: 'auto' }}>
          <pre style={{
            fontFamily: 'var(--font-family-light)',
            fontSize: 'var(--font-size-status-small)',
            color: 'var(--text-secondary)',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            margin: 0,
            padding: 'var(--padding-s)',
            userSelect: 'text',
          }}>
            {stepsContent}
          </pre>
        </div>
      )}
    </div>
  );
}

function WorkflowPlanSection({ plan }: { plan: NonNullable<DisplayableAgentTask['workflowPlan']> }) {
  const [expanded, setExpanded] = useState(true);

  return (
    <div className="workflow-plan">
      <div
        className="workflow-plan-header"
        onClick={() => setExpanded(!expanded)}
      >
        <span>Workflow Plan</span>
        <Chevron direction={expanded ? 'down' : 'right'} />
      </div>
      {expanded && (
        <div className="workflow-plan-body">
          {plan.todos.map((todo) => (
            <div key={todo.id} className="workflow-todo">
              <div className="workflow-todo-title">{todo.title}</div>
              {todo.steps.map((step) => (
                <div key={step.id} className="workflow-step">
                  <div className={`step-status-icon ${step.status || 'pending'}`} />
                  <span>{step.description}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
