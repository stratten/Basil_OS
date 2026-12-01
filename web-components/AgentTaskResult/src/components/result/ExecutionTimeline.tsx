import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ProgressStep, StepDetailEntry, TimelineEntry } from '../../types';
import CollapsiblePresence from '@shared/disclosure/CollapsiblePresence';
import ExecutionDisclosureChevron from '@shared/disclosure/ExecutionDisclosureChevron';
import { plainMarkdownText } from '@shared/text/plainMarkdownText';
import { usePresenceTransition } from '@shared/motion/usePresenceTransition';
import { normalizeProgressStepText } from './progressStepText';
import { conciseExecutionStepText, selectActivityTrail } from './activityPresentation';
import {
  hasVisibleActivity,
  nextActivityDisclosure,
  readableActivityCount,
  selectFallbackActivityTrail,
  type ActivityDisclosure,
} from './activityDockPresentation';

export type ActivityStatusTone = 'live' | 'attention' | 'paused' | 'partial' | 'danger' | 'neutral' | 'success';

/** Passed while a run's step-by-step activity has not been loaded yet. The section then shows a plain "Activity" row instead of a count it cannot know, and asks for the activity when the reader opens it. */
export interface LazyTimelineState {
  status: 'idle' | 'loading' | 'error';
  onRequest: () => void;
}

/** Run state shown in the dock header; present only when the dock is acting as the run status card. */
export interface ActivityStatusDisplay {
  tone: ActivityStatusTone;
  label: string;
  /** Short qualifier after the label, such as elapsed seconds. */
  detail?: string;
  /** Replaces the latest-activity text in the collapsed header. */
  summary?: string;
  /** Used only when no activity entry has produced a readable latest label yet. */
  fallbackSummary?: string;
}

export function ProgressStepsSection({
  steps,
  timeline,
  stepDetails,
  selectedDetailId,
  onSelectDetail,
  isProcessing,
  presentation = 'inline',
  hasUnreadLiveContent = false,
  onJumpToLatestContent,
  status,
  statusFooter,
  statusActions,
  showTrail = true,
  lazyTimeline,
}: {
  steps: ProgressStep[];
  timeline?: TimelineEntry[];
  stepDetails?: StepDetailEntry[];
  selectedDetailId?: string | null;
  onSelectDetail?: (detail: StepDetailEntry, isLatest: boolean) => void;
  isProcessing: boolean;
  presentation?: 'inline' | 'dock';
  hasUnreadLiveContent?: boolean;
  onJumpToLatestContent?: () => void;
  status?: ActivityStatusDisplay;
  statusFooter?: ReactNode;
  /** Controls drawn in the header row, left of the chevron. They sit beside the header button because a button cannot hold another button. */
  statusActions?: ReactNode;
  showTrail?: boolean;
  lazyTimeline?: LazyTimelineState;
}) {
  // The activity trail only opens when the reader opens it, whatever state the run is in.
  const [disclosure, setDisclosure] = useState<ActivityDisclosure>('collapsed');
  const fullDetailsExpanded = disclosure === 'full';
  // The dock's rows have to stay on screen while its height folds away. Mounted only while the dock is open, they vanish the instant it closes, nothing is left to shrink, and the dock snaps shut instead of gliding the way it glides open.
  const dockBodyPresence = usePresenceTransition<HTMLDivElement>(presentation === 'dock' && disclosure !== 'collapsed');
  // The rows also keep the view they had when the reader closed the dock (the short trail or the full list), so closing from the full list does not swap to the short one halfway through the fold.
  const retainedDisclosure = useRef<ActivityDisclosure>(disclosure);
  if (disclosure !== 'collapsed') retainedDisclosure.current = disclosure;
  const bodyDisclosure = disclosure === 'collapsed' ? retainedDisclosure.current : disclosure;
  const listRef = useRef<HTMLDivElement>(null);
  const userScrolledRef = useRef(false);

  const hasTimeline = timeline && timeline.length > 0;
  const timelineEntries = timeline ?? [];
  const entryCount = hasTimeline ? timelineEntries.length : steps.length;
  const activityTrail = selectActivityTrail(timelineEntries);
  const hasActivityTrail = activityTrail.length > 0;
  const hasFullDetails = entryCount > 0;
  const isLive = isProcessing && entryCount > 0;
  const details = stepDetails || [];
  const latestDetailId = details[details.length - 1]?.id;

  const readableActivityEntries = selectActivityTrail(timelineEntries, 0);
  const latestReadableActivity = readableActivityEntries[readableActivityEntries.length - 1];
  const readableCount = readableActivityCount(timelineEntries) || steps.length;
  const latestStep = steps[steps.length - 1];

  const findDetailForTimelineEntry = (entry: TimelineEntry): StepDetailEntry | undefined => {
    return details.find(detail =>
      detail.id === entry.id ||
      detail.correlation_id === entry.id ||
      (entry.step_id && detail.step_id === entry.step_id) ||
      detail.summary === entry.content ||
      detail.content === entry.content
    );
  };

  const findDetailForStep = (step: ProgressStep): StepDetailEntry | undefined => {
    return details.find(detail =>
      (step.id && (detail.step_id === step.id || detail.correlation_id === step.id)) ||
      detail.summary === step.step ||
      detail.content === step.step
    );
  };

  useEffect(() => {
    const el = listRef.current;
    if (!el || !fullDetailsExpanded || userScrolledRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [entryCount, fullDetailsExpanded, isProcessing]);

  useEffect(() => {
    if (isProcessing) {
      userScrolledRef.current = false;
    }
  }, [isProcessing]);

  // An open section that is still waiting for its activity asks for it, including when a copy that was dropped to save memory has to be fetched again.
  const lazyStatus = lazyTimeline?.status;
  const requestLazyTimeline = lazyTimeline?.onRequest;
  useEffect(() => {
    if (lazyStatus === 'idle' && disclosure !== 'collapsed') requestLazyTimeline?.();
  }, [lazyStatus, disclosure, requestLazyTimeline]);

  const handleScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
    userScrolledRef.current = !atBottom;
  };

  const fullCount = hasTimeline ? timelineEntries.length : steps.length;
  const showFullList = fullDetailsExpanded && hasFullDetails;
  const visibleTimelineEntries = showFullList ? timelineEntries : activityTrail;

  const renderTimelineRows = (entries: TimelineEntry[]) => entries.map((entry, i) => (
    <TimelineEntryRow
      key={entry.id || `activity-${i}`}
      entry={entry}
      detail={findDetailForTimelineEntry(entry)}
      isSelected={!!findDetailForTimelineEntry(entry) && selectedDetailId === findDetailForTimelineEntry(entry)?.id}
      onSelect={(detail) => onSelectDetail?.(detail, detail.id === latestDetailId)}
    />
  ));

  const renderStepRows = (visibleSteps = steps) => visibleSteps.map((step, i) => (
    <StepRow
      key={step.id || i}
      step={step}
      detail={findDetailForStep(step)}
      isSelected={!!findDetailForStep(step) && selectedDetailId === findDetailForStep(step)?.id}
      onSelect={(detail) => onSelectDetail?.(detail, detail.id === latestDetailId)}
    />
  ));

  const latestActivityLabel = latestReadableActivity
    ? conciseExecutionStepText(
      latestReadableActivity.content,
      findDetailForTimelineEntry(latestReadableActivity),
    )
    : latestStep
      ? conciseExecutionStepText(normalizeProgressStepText(latestStep.step), findDetailForStep(latestStep))
      : '';

  if (presentation === 'dock') {
    const dockHasActivity = hasVisibleActivity(timelineEntries, steps);
    if (!status && !dockHasActivity) {
      return null;
    }

    const dockBodyOpen = disclosure !== 'collapsed';
    const dockVisibleEntries = bodyDisclosure === 'full' ? timelineEntries : activityTrail;
    const dockTrailVisible = showTrail && dockHasActivity;
    // A bar with nothing to open must not offer to open: the chevron would toggle an empty body.
    const dockHasBody = dockTrailVisible;
    // The count advertises the trail, so it is shown only where the bar can open it. A finished turn's Activity row owns the trail.
    const showActivityCount = dockHasActivity && !(status && !showTrail);
    const headerSummary = status?.summary ?? (latestActivityLabel || status?.fallbackSummary || '');
    const beaconVisible = status ? status.tone === 'live' : isLive;

    return (
      <section
        className={`execution-activity-dock${status ? ` run-status-card run-status-card--${status.tone}` : ''}`}
        aria-label={status ? `Run status: ${status.label}` : undefined}
      >
        <div className={`execution-activity-dock-header-row${statusActions ? ' execution-activity-dock-header-row--actions' : ''}${dockHasBody ? ' execution-activity-dock-header-row--chevron' : ''}`}>
        <button
          type="button"
          className="execution-activity-dock-header"
          aria-expanded={dockHasBody ? dockBodyOpen : undefined}
          disabled={!dockHasBody}
          onClick={() => setDisclosure(current => nextActivityDisclosure(current, 'toggleTrail'))}
        >
          <span className="execution-activity-dock-beacon-slot">
            {beaconVisible ? <span className="execution-live-beacon" aria-hidden="true" /> : null}
            {status && !beaconVisible ? (
              <span className={`run-status-dot run-status-dot--${status.tone}${status.tone === 'partial' ? ' outcome-partial-mark' : ''}`} aria-hidden="true" />
            ) : null}
          </span>
          {status ? (
            <span className="run-status-label">
              {status.label}
              {status.detail ? <span className="run-status-detail">{` · ${status.detail}`}</span> : null}
            </span>
          ) : null}
          {status && (showActivityCount || headerSummary) ? <span className="run-status-separator" aria-hidden="true" /> : null}
          {showActivityCount ? (
            <span className="execution-activity-dock-count">
              <span className="execution-activity-dock-count-sizer" aria-hidden="true">Activity · 000 updates</span>
              <span className="execution-activity-dock-count-value">Activity · {readableCount} {readableCount === 1 ? 'update' : 'updates'}</span>
            </span>
          ) : null}
          {headerSummary ? (
            <span className="execution-activity-dock-latest">{headerSummary}</span>
          ) : <span className="execution-activity-dock-latest" />}
          {dockHasBody ? <ExecutionDisclosureChevron expanded={dockBodyOpen} /> : null}
        </button>
        {statusActions}
        </div>

        {hasUnreadLiveContent && onJumpToLatestContent ? (
          <button
            type="button"
            className="execution-activity-dock-jump"
            onClick={onJumpToLatestContent}
          >
            Jump to latest
          </button>
        ) : null}

        <div
          ref={dockBodyPresence.regionRef}
          className={`execution-activity-dock-body${dockBodyOpen ? ' is-open' : ''}`}
          aria-hidden={dockBodyOpen ? undefined : true}
          {...(dockBodyOpen ? {} : { inert: '' })}
          onTransitionEnd={event => {
            // The height fold outlasts the fade, so the rows stay mounted until it ends and are released then.
            if (event.target === event.currentTarget && event.propertyName === 'grid-template-rows') dockBodyPresence.settle();
          }}
        >
          <div className="execution-activity-dock-body-inner">
            {dockBodyPresence.shouldRender && dockTrailVisible && hasTimeline && hasActivityTrail ? (
              <div
                ref={bodyDisclosure === 'full' ? listRef : undefined}
                onScroll={bodyDisclosure === 'full' ? handleScroll : undefined}
                className="execution-activity-dock-list"
                style={bodyDisclosure === 'full' ? { maxHeight: 250, overflow: 'auto' } : undefined}
              >
                {renderTimelineRows(dockVisibleEntries)}
              </div>
            ) : null}

            {dockBodyPresence.shouldRender && dockTrailVisible && !hasActivityTrail && steps.length > 0 ? (
              <div
                ref={bodyDisclosure === 'full' ? listRef : undefined}
                onScroll={bodyDisclosure === 'full' ? handleScroll : undefined}
                className="execution-activity-dock-list"
                style={bodyDisclosure === 'full' ? { maxHeight: 250, overflow: 'auto' } : undefined}
              >
                {renderStepRows(
                  bodyDisclosure === 'full'
                    ? steps
                    : selectFallbackActivityTrail(steps),
                )}
              </div>
            ) : null}

            {dockBodyPresence.shouldRender && dockTrailVisible && bodyDisclosure === 'trail' && hasFullDetails ? (
              <button
                type="button"
                className="execution-step-row activity-fulldetails-toggle execution-activity-dock-control"
                onClick={() => setDisclosure(current => nextActivityDisclosure(current, 'showFull'))}
              >
                <span className="execution-step-text" style={{
                  fontFamily: 'var(--font-family-medium)', fontSize: 'var(--font-size-status-small)',
                  color: 'var(--text-tertiary)',
                }}>
                  {`Full Details (${fullCount})`}
                </span>
                <ExecutionDisclosureChevron expanded={false} />
              </button>
            ) : null}

            {dockBodyPresence.shouldRender && dockTrailVisible && bodyDisclosure === 'full' ? (
              <div className="execution-activity-dock-controls">
                <button
                  type="button"
                  className="execution-step-row activity-fulldetails-toggle execution-activity-dock-control"
                  onClick={() => setDisclosure(current => nextActivityDisclosure(current, 'showLess'))}
                >
                  <span className="execution-step-text" style={{
                    fontFamily: 'var(--font-family-medium)', fontSize: 'var(--font-size-status-small)',
                    color: 'var(--text-tertiary)',
                  }}>
                    Show less
                  </span>
                  <ExecutionDisclosureChevron expanded={false} />
                </button>
                <button
                  type="button"
                  className="execution-activity-dock-control execution-activity-dock-collapse"
                  onClick={() => setDisclosure(current => nextActivityDisclosure(current, 'collapse'))}
                >
                  Collapse activity
                </button>
              </div>
            ) : null}

          </div>
        </div>
        {/* The reason and the Retry or Continue actions stay visible while the trail is folded, so a stopped run never hides how to recover. */}
        {statusFooter ? <div className="run-status-footer">{statusFooter}</div> : null}
      </section>
    );
  }

  if (lazyTimeline) {
    return (
      <div style={{ padding: '0 var(--padding-xs)', marginBottom: 'var(--padding-m)' }}>
        <LazyActivitySection
          lazyTimeline={lazyTimeline}
          open={disclosure !== 'collapsed'}
          onToggle={() => {
            if (disclosure === 'collapsed') lazyTimeline.onRequest();
            setDisclosure(current => nextActivityDisclosure(current, 'toggleTrail'));
          }}
        />
      </div>
    );
  }

  return (
    <div style={{ padding: '0 var(--padding-xs)', marginBottom: 'var(--padding-m)' }}>
      {(hasActivityTrail || hasFullDetails) && (
        <section className="activity-summary">
          <button
            type="button"
            className="activity-summary-header"
            aria-expanded={disclosure !== 'collapsed'}
            onClick={() => setDisclosure(current => nextActivityDisclosure(current, 'toggleTrail'))}
          >
            {isLive ? <span className="execution-live-beacon" aria-hidden="true" /> : null}
            <span className="activity-summary-header-count">Activity · {readableCount} {readableCount === 1 ? 'update' : 'updates'}</span>
            {disclosure === 'collapsed' && latestActivityLabel ? (
              <span className="activity-summary-header-latest">{latestActivityLabel}</span>
            ) : null}
            <ExecutionDisclosureChevron expanded={disclosure !== 'collapsed'} />
          </button>

          <CollapsiblePresence visible={disclosure !== 'collapsed'}>
            <div
              ref={listRef}
              onScroll={handleScroll}
              className="activity-summary-list"
              style={showFullList ? { maxHeight: 250, overflow: 'auto' } : undefined}
            >
              {hasActivityTrail
                ? renderTimelineRows(visibleTimelineEntries)
                : renderStepRows(showFullList ? steps : selectFallbackActivityTrail(steps))}
              {hasFullDetails && (
                <button
                  type="button"
                  className="execution-step-row activity-fulldetails-toggle"
                  onClick={() => setDisclosure(current =>
                    nextActivityDisclosure(current, fullDetailsExpanded ? 'showLess' : 'showFull')
                  )}
                >
                  <span className="execution-step-text" style={{
                    fontFamily: 'var(--font-family-medium)', fontSize: 'var(--font-size-status-small)',
                    color: 'var(--text-tertiary)',
                  }}>
                    {fullDetailsExpanded ? 'Show less' : `Full Details (${fullCount})`}
                  </span>
                  <ExecutionDisclosureChevron expanded={fullDetailsExpanded} />
                </button>
              )}
            </div>
          </CollapsiblePresence>
        </section>
      )}
    </div>
  );
}

function LazyActivitySection({
  lazyTimeline,
  open,
  onToggle,
}: {
  lazyTimeline: LazyTimelineState;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <section className="activity-summary">
      <button type="button" className="activity-summary-header" aria-expanded={open} onClick={onToggle}>
        <span className="activity-summary-header-count">Activity</span>
        <ExecutionDisclosureChevron expanded={open} />
      </button>
      <CollapsiblePresence visible={open}>
        <div className="activity-summary-list">
          {lazyTimeline.status === 'error' ? (
            <button type="button" className="execution-step-row activity-fulldetails-toggle" onClick={lazyTimeline.onRequest}>
              <span className="execution-step-text">Could not load this run&apos;s activity. Try again</span>
            </button>
          ) : (
            <div className="execution-step-row" role="status">
              <span className="execution-step-text">Loading activity…</span>
            </div>
          )}
        </div>
      </CollapsiblePresence>
    </section>
  );
}

function TimelineEntryRow({
  entry,
  detail,
  isSelected,
  onSelect,
}: {
  entry: TimelineEntry;
  detail?: StepDetailEntry;
  isSelected?: boolean;
  onSelect?: (detail: StepDetailEntry) => void;
}) {
  const isThinking = entry.type === 'thinking';
  const isComplete = entry.type === 'tool_complete' || entry.type === 'step';
  const normalizedContent = normalizeProgressStepText(entry.content);
  const displayContent = conciseExecutionStepText(entry.content, detail);

  if (isThinking) {
    const plainContent = plainMarkdownText(normalizedContent);
    const preview = plainContent.length > 120
      ? plainContent.slice(0, 120) + '…'
      : plainContent;
    return (
      <button
        type="button"
        className={`execution-step-row ${detail ? 'has-detail' : ''} ${isSelected ? 'selected' : ''}`}
        onClick={() => detail && onSelect?.(detail)}
        disabled={!detail}
      >
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="var(--secondary)" strokeWidth="1.3" style={{ flexShrink: 0, marginTop: 1 }}>
          <circle cx="8" cy="8" r="6" />
          <circle cx="8" cy="8" r="2" fill="var(--secondary)" />
        </svg>
        <span className="execution-step-text" style={{
          fontFamily: 'var(--font-family-light)', fontSize: 'var(--font-size-status-small)',
          color: 'var(--text-secondary)', fontStyle: 'italic',
          whiteSpace: 'pre-wrap', wordBreak: 'break-word', userSelect: 'text',
        }}>
          {preview}
        </span>
        <DetailDisclosureIcon visible={!!detail} />
      </button>
    );
  }

  return (
    <button
      type="button"
      className={`execution-step-row ${detail ? 'has-detail' : ''} ${isSelected ? 'selected' : ''}`}
      onClick={() => detail && onSelect?.(detail)}
      disabled={!detail}
    >
      {isComplete ? (
        <svg width="11" height="11" viewBox="0 0 16 16" fill="var(--success-base)" style={{ flexShrink: 0, marginTop: 1 }}>
          <path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0zm3.41 5.09a.75.75 0 0 0-1.06-.04L7.2 8.04 5.64 6.59a.75.75 0 1 0-1.02 1.1l2.1 1.95a.75.75 0 0 0 1.04-.03l3.65-3.46a.75.75 0 0 0-.04-1.06z"/>
        </svg>
      ) : (
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="var(--text-tertiary)" strokeWidth="1.3" style={{ flexShrink: 0, marginTop: 1 }}>
          <circle cx="8" cy="8" r="6" />
        </svg>
      )}
      <span className="execution-step-text" style={{
        fontFamily: 'var(--font-family-light)', fontSize: 'var(--font-size-status-small)',
        color: isComplete ? 'var(--text-secondary)' : 'var(--text-primary)',
        whiteSpace: 'pre-wrap', wordBreak: 'break-word', userSelect: 'text',
      }}>
        {displayContent}
      </span>
      <DetailDisclosureIcon visible={!!detail} />
    </button>
  );
}

function DetailDisclosureIcon({ visible }: { visible: boolean }) {
  return (
    <span
      aria-hidden="true"
      style={{
        width: 12,
        height: 12,
        flexShrink: 0,
        marginTop: 1,
        opacity: visible ? 0.75 : 0,
        color: 'var(--text-secondary)',
        transition: 'opacity var(--motion-quick, 150ms) var(--motion-ease, cubic-bezier(0.2, 0.8, 0.2, 1))',
      }}
    >
      {visible && (
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 4l4 4-4 4" />
        </svg>
      )}
    </span>
  );
}

function StepRow({
  step,
  detail,
  isSelected,
  onSelect,
}: {
  step: ProgressStep;
  detail?: StepDetailEntry;
  isSelected?: boolean;
  onSelect?: (detail: StepDetailEntry) => void;
}) {
  const normalizedStepText = normalizeProgressStepText(step.step);

  return (
    <button
      type="button"
      className={`execution-step-row ${detail ? 'has-detail' : ''} ${isSelected ? 'selected' : ''}`}
      onClick={() => detail && onSelect?.(detail)}
      disabled={!detail}
    >
      {step.isComplete ? (
        <svg width="11" height="11" viewBox="0 0 16 16" fill="var(--success-base)" style={{ flexShrink: 0, marginTop: 1 }}>
          <path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0zm3.41 5.09a.75.75 0 0 0-1.06-.04L7.2 8.04 5.64 6.59a.75.75 0 1 0-1.02 1.1l2.1 1.95a.75.75 0 0 0 1.04-.03l3.65-3.46a.75.75 0 0 0-.04-1.06z"/>
        </svg>
      ) : step.isActive ? (
        <span style={{ display: 'inline-block', width: 11, height: 11, flexShrink: 0, marginTop: 1 }}>
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="var(--processing-base)" strokeWidth="1.5" strokeDasharray="3 2">
            <circle cx="8" cy="8" r="6" />
          </svg>
        </span>
      ) : (
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="var(--text-tertiary)" strokeWidth="1.3" style={{ flexShrink: 0, marginTop: 1, opacity: 0.5 }}>
          <circle cx="8" cy="8" r="6" />
        </svg>
      )}
      <span className="execution-step-text" style={{
        fontFamily: 'var(--font-family-light)', fontSize: 'var(--font-size-status-small)',
        color: step.isActive ? 'var(--text-primary)' : step.isComplete ? 'var(--text-secondary)' : 'var(--text-tertiary)',
        whiteSpace: 'pre-wrap', wordBreak: 'break-word', userSelect: 'text',
      }}>
        {conciseExecutionStepText(normalizedStepText, detail)}
      </span>
      <DetailDisclosureIcon visible={!!detail} />
    </button>
  );
}
