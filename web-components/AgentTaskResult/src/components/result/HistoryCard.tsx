import { useCallback, useMemo, useState } from 'react';
import type { AgentTaskHistoryItem, StepDetailEntry } from '../../types';
import {
  requestTurnTimeline,
  stepDetailsForLoadedTimeline,
  useTurnTimelineEntries,
  useTurnTimelineStatus,
} from '../../store/turnTimelineStore';
import MarkdownRenderer from '../MarkdownRenderer';
import { ResultCard } from './ResultCard';
import AnimatedContentHeight from '@shared/disclosure/AnimatedContentHeight';
import CollapsiblePresence from '@shared/disclosure/CollapsiblePresence';
import ExecutionDisclosureChevron from '@shared/disclosure/ExecutionDisclosureChevron';
import { ProgressStepsSection } from './ExecutionTimeline';
import { ReasoningWithInteractions } from '../interaction/InteractionExchange';
import EarlierWorkRow, { type EarlierWorkReveal } from '../interaction/EarlierWorkRow';
import { userInteractionsFromTimeline } from '../interaction/userInteractions';
import { FilesDisplay, ReferencePathsList } from './ResultAttachments';
import { formatBulletPoints, normalizeResultForPresentation, parseResult, resultDeliveredTimestamp, splitRunDetails } from './resultContentUtils';
import { RunDetailsDisclosure } from './RunDetailsDisclosure';
import { formatTimestampForDisplay, useDateDisplayPreferences } from '../../app/display/dateDisplay';
import AgentTaskOriginChip from '../request/AgentTaskOriginChip';
import RequestDisplay from '../request/RequestDisplay';
import { plainMarkdownText } from '../../../../shared/text/plainMarkdownText';
import { ResultFooter } from './ResultFooter';
import StandingRuleTurnCallout from '../rules/StandingRuleTurnCallout';

const COLLAPSED_PREVIEW_MAX_CHARACTERS = 600;

export function HistoryCard({ item, rootTaskId, isExpanded, onToggle, selectedDetailId, onSelectDetail, revealInteraction = null }: {
  item: AgentTaskHistoryItem;
  rootTaskId?: string;
  isExpanded: boolean;
  onToggle: () => void;
  selectedDetailId?: string | null;
  onSelectDetail?: (detail: StepDetailEntry, isLatest: boolean) => void;
  /** A jump to one of this turn's decisions, so the folded reasoning and requests open when it lies inside them. */
  revealInteraction?: EarlierWorkReveal | null;
}) {
  const dateDisplay = useDateDisplayPreferences();
  const timeStr = useMemo(
    () => formatTimestampForDisplay(item.timestamp, dateDisplay),
    [item.timestamp, dateDisplay]
  );

  const presentationResult = useMemo(
    () => normalizeResultForPresentation(item.result, item.outcome),
    [item.outcome, item.result],
  );
  const histParsed = useMemo(() => parseResult(presentationResult), [presentationResult]);
  // A run in a long chain arrives with only the part of its timeline that is shown without opening its activity. Its complete timeline loads on demand and replaces that part, and the decisions below read the same either way.
  const holdsLeanTimeline = item.timelineComplete === false;
  const loadedTimeline = useTurnTimelineEntries(item.id);
  const timelineStatus = useTurnTimelineStatus(item.id);
  const timeline = loadedTimeline ?? item.executionTimeline;
  const stepDetails = loadedTimeline ? stepDetailsForLoadedTimeline(loadedTimeline) : item.stepDetails;
  const loadActivity = useCallback(() => requestTurnTimeline(item.id, { priority: true }), [item.id]);
  const lazyTimeline = holdsLeanTimeline && !loadedTimeline
    ? { status: timelineStatus === 'error' ? 'error' as const : timelineStatus === 'loading' ? 'loading' as const : 'idle' as const, onRequest: loadActivity }
    : undefined;
  const hasTimeline = holdsLeanTimeline || Boolean(timeline && timeline.length > 0);
  // Only an opened card shows decisions, so a collapsed card in a long chain does no work for them.
  const userInteractions = useMemo(
    () => (isExpanded ? userInteractionsFromTimeline(timeline, { runEnded: true }) : []),
    [isExpanded, timeline],
  );
  const histRunDetails = useMemo(() => splitRunDetails(histParsed.userSummary), [histParsed.userSummary]);
  const plainRequest = useMemo(() => plainMarkdownText(item.agentTaskText), [item.agentTaskText]);
  // The cap only bounds the DOM. The two-line clamp on .history-card__preview does the visible shortening and adds the ellipsis, which a short hard cut would suppress by leaving the text exactly two lines long.
  const collapsedPreview = useMemo(
    () => plainMarkdownText(histRunDetails.narrative).substring(0, COLLAPSED_PREVIEW_MAX_CHARACTERS),
    [histRunDetails.narrative],
  );
  const alertSeverityClass = item.resultSeverity === 'warning'
    ? 'history-card__alert--warning'
    : 'history-card__alert--error';
  const hasError = Boolean(item.errorMessage)
    && item.outcome?.trim().toLowerCase() !== 'completed_with_warnings';

  return (
    <div
      className={`agent-task-card history-card${isExpanded ? ' history-card--expanded' : ''}`}
      data-run-content={item.id}
      onClick={onToggle}
    >
      {/* The folded and opened presentations are two different layouts, so the card eases between their heights and everything below it slides instead of jumping. */}
      <AnimatedContentHeight changeKey={isExpanded}>
      {!isExpanded ? (
        <div className="history-card__collapsed">
          <div className="history-card__collapsed-head">
            <span className="history-card__request-line">
              {plainRequest}
            </span>
            <span className="history-card__time">
              {timeStr}
            </span>
            <AgentTaskOriginChip originType={item.originType} originId={item.originId} />
          </div>
          <div className="history-card__preview">
            {collapsedPreview}
          </div>
          {item.files.length > 0 && (
            <div className="history-card__files">
              <svg width="10" height="10" viewBox="0 0 14 16" fill="var(--text-secondary)">
                <path d="M8 0H3a1.5 1.5 0 0 0-1.5 1.5v13A1.5 1.5 0 0 0 3 16h8a1.5 1.5 0 0 0 1.5-1.5V5L8 0z"/>
              </svg>
              <span className="history-card__files-label">
                {item.files.length} file{item.files.length === 1 ? '' : 's'}
              </span>
            </div>
          )}
        </div>
      ) : (
        <div>
          <div className="history-card__head">
            <div className="history-card__head-main">
              <div className="history-card__request-full" title={plainRequest}>
                {plainRequest}
              </div>
              <div className="history-card__time--expanded">
                {timeStr}
              </div>
              <AgentTaskOriginChip originType={item.originType} originId={item.originId} />
              {(item.reference_paths.length > 0 || (item.connection_references?.length ?? 0) > 0) && (
                <ReferencePathsList paths={item.reference_paths} connections={item.connection_references} />
              )}
            </div>
            <svg className="history-card__collapse-icon" width="11" height="11" viewBox="0 0 16 16" fill="var(--secondary)">
              <path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0zM4.5 9.5L8 6l3.5 3.5"/>
            </svg>
          </div>

          <div className="history-card__divider" />
          {/* Expanded result — matches Swift's AgentTaskResultContentView */}
          <div className="history-card__body" onClick={e => e.stopPropagation()}>
            <RequestDisplay
              originalPrompt={item.agentTaskText}
              displayPromptMarkdown={item.displayPromptMarkdown}
              originType={item.originType}
              originId={item.originId}
            />
            {/* An earlier turn's reasoning and requests are folded into one row of counts, because in a long chain they take most of the page and bury the requests and results a reader is scanning for. Opened, the row shows them exactly as the latest turn does. */}
            {item.thinkingSegments?.length || userInteractions.length ? (
              <EarlierWorkRow segments={item.thinkingSegments || []} interactions={userInteractions} reveal={revealInteraction}>
                <ReasoningWithInteractions
                  segments={item.thinkingSegments || []}
                  interactions={userInteractions}
                  isLive={false}
                  collapseForResponse={false}
                />
              </EarlierWorkRow>
            ) : null}
            {/* Execution timeline from history (interleaved thinking + steps) */}
            {(hasTimeline || (item.executionSteps && item.executionSteps.length > 0)) && (
              <div data-run-section="activity">
                <ProgressStepsSection
                  steps={item.executionSteps || []}
                  timeline={timeline || []}
                  stepDetails={stepDetails}
                  selectedDetailId={selectedDetailId}
                  onSelectDetail={onSelectDetail}
                  isProcessing={false}
                  lazyTimeline={lazyTimeline}
                />
              </div>
            )}
            {/* Error banner for failed history items */}
            {hasError && (
              <div className={`history-card__alert ${alertSeverityClass}`}>
                {item.resultSeverity === 'warning' ? (
                  <span className="history-card__alert-icon outcome-partial-mark" aria-hidden="true" />
                ) : (
                  <svg className="history-card__alert-icon" width="10" height="10" viewBox="0 0 16 16">
                    <path d="M8.982 1.566a1.13 1.13 0 0 0-1.964 0L.165 13.233c-.457.778.091 1.767.982 1.767h13.706c.891 0 1.439-.99.982-1.767L8.982 1.566zM8 5c.535 0 .954.462.9.995l-.35 3.507a.552.552 0 0 1-1.1 0L7.1 5.995A.905.905 0 0 1 8 5zm.002 6a1 1 0 1 1 0 2 1 1 0 0 1 0-2z"/>
                  </svg>
                )}
                {/* Same rationale as the live-result error banner above: the
                    agent's failure text is often markdown, so we render it
                    through MarkdownRenderer with the error color pinned on
                    the wrapper. Slightly smaller font here matches the
                    history-card density (status-small instead of callout) so
                    historical failures don't visually outweigh more recent
                    in-flight content. */}
                <div className="error-markdown history-card__alert-text">
                  <MarkdownRenderer content={item.errorMessage || ''} />
                </div>
              </div>
            )}
            {histParsed.technicalSteps.length > 0 &&
              !(hasTimeline || item.executionSteps?.length) && (
              <ExecutionSteps stepsContent={histParsed.technicalSteps} />
            )}
            <ResultCard label={hasError ? 'Partial Result:' : 'Result:'} copyText={presentationResult}>
              <MarkdownRenderer content={formatBulletPoints(histRunDetails.narrative)} />
            </ResultCard>
            <ResultFooter
              timestamp={resultDeliveredTimestamp(item.executionTimeline, item.timestamp)}
              modelId={item.modelUsed}
            />
            <RunDetailsDisclosure details={histRunDetails.details} />
            <FilesDisplay files={item.files} resultText={presentationResult} taskContext={{ agentTaskId: item.id }} />
            {rootTaskId && (
              <div onClick={(event) => event.stopPropagation()}>
                <StandingRuleTurnCallout rootTaskId={rootTaskId} agentTaskId={item.id} />
              </div>
            )}
          </div>
        </div>
      )}
      </AnimatedContentHeight>
    </div>
  );
}

function ExecutionSteps({ stepsContent }: { stepsContent: string }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="history-card__steps">
      <div
        className="execution-steps-header"
        onClick={() => setExpanded(!expanded)}
      >
        <div className="history-card__steps-title">
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="var(--text-tertiary)" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="6" cy="6" r="4.5" />
            <circle cx="11" cy="11" r="3.5" />
            <path d="M6 4v2h2M11 9.5v1.5h1.5" />
          </svg>
          <span className="history-card__steps-label">
            Execution Steps
          </span>
        </div>
        <ExecutionDisclosureChevron expanded={expanded} />
      </div>

      <CollapsiblePresence visible={expanded}>
        <div className="execution-steps-body history-card__steps-body">
          <pre className="history-card__steps-pre">
            {stepsContent}
          </pre>
        </div>
      </CollapsiblePresence>
    </div>
  );
}
