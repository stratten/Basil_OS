import { useEffect, useId, useMemo, useRef } from 'react';
import CollapsiblePresence from '@shared/disclosure/CollapsiblePresence';
import { Chevron } from '@shared/icons/Chevron';
import { useListReorderAnimation } from '@shared/motion/useListReorderAnimation';
import type { DerivedAgentTaskArtifacts } from '../artifacts/artifactDerivation';
import type { AgentRunOverviewPresentation } from './agentRunPresentation';
import { isRevisionNumber, type AgentTaskRunFocusSummary } from './agentTaskRunFocus';
import { deriveAgentRunMapTurns, RUN_STATUS_TONE_CLASS } from './agentRunMapPresentation';
import { EMPTY_RUN_ARTIFACTS, RunCard } from './RunCard';
import { ModelUsedLabel } from '../result/ModelUsedLabel';
import { navigationTargetForStage, type RunNavigationTarget } from './runNavigation';
import { scrollVerticallyIntoView } from '../scrollVerticallyIntoView';
import ScheduledCheckGlyph from './ScheduledCheckGlyph';

interface AgentRunMapProps {
  runs: AgentTaskRunFocusSummary[];
  focusedRunId: string;
  locationRunId: string;
  currentRunId: string;
  peekedRunIds: string[];
  focusedPresentation: AgentRunOverviewPresentation;
  focusedIsProcessing: boolean;
  artifacts: DerivedAgentTaskArtifacts;
  onPreviewArtifact: (artifactId: string) => void;
  onNavigateRun: (runId: string, target: RunNavigationTarget) => void;
  onTogglePeekRun: (runId: string) => void;
  onOpenRunDocuments: (runId: string) => void;
  onJumpToLatestRun: () => void;
}

export function AgentRunMap({
  runs,
  focusedRunId,
  locationRunId,
  currentRunId,
  peekedRunIds,
  focusedPresentation,
  focusedIsProcessing,
  artifacts,
  onPreviewArtifact,
  onNavigateRun,
  onTogglePeekRun,
  onOpenRunDocuments,
  onJumpToLatestRun,
}: AgentRunMapProps) {
  const idPrefix = useId();
  const listRef = useRef<HTMLOListElement>(null);
  const turns = useMemo(() => deriveAgentRunMapTurns(runs), [runs]);
  const currentRun = runs.find(run => run.id === currentRunId);
  const showJumpToLatest = Boolean(currentRun?.isProcessing) && locationRunId !== currentRunId;
  // A turn that is added, such as a follow-up, fades in and the turns around it slide, instead of the map jumping to its new length.
  useListReorderAnimation(listRef, turns.map(turn => turn.run.id));

  useEffect(() => {
    const locationTurn = listRef.current?.querySelector<HTMLElement>('.agent-run-map-turn.is-location');
    if (locationTurn) scrollVerticallyIntoView(locationTurn, { block: 'nearest' });
  }, [locationRunId]);

  return (
    <nav className="agent-run-map" aria-label="Task map">
      <div className="agent-run-map-header">
        <span className="agent-run-map-title">Task map · {runs.length} turns</span>
        {showJumpToLatest && (
          <button type="button" className="agent-run-map-jump" onClick={onJumpToLatestRun}>
            Jump to latest
          </button>
        )}
      </div>
      <ol className="agent-run-map-turns" ref={listRef}>
        {turns.map((turn, index) => {
          const runId = turn.run.id;
          const bodyId = `${idPrefix}-turn-${index}`;
          const isLocation = runId === locationRunId;
          const isFocused = runId === focusedRunId;
          const isPeeked = peekedRunIds.includes(runId);
          const isExpanded = isLocation || isFocused || isPeeked;
          const canTogglePeek = !isLocation && !isFocused;
          const attention = isExpanded ? null : turn.attention;
          const documentLabel = isFocused ? null : turn.documentLabel;

          return (
            <li
              key={runId}
              data-flip-key={runId}
              className={`agent-run-map-turn${isLocation ? ' is-location' : ''}${isExpanded ? ' is-expanded' : ''}`}
            >
              <div className="agent-run-map-turn-header">
                {canTogglePeek ? (
                  <button
                    type="button"
                    className="agent-run-map-turn-toggle"
                    aria-expanded={isPeeked}
                    aria-controls={isPeeked ? bodyId : undefined}
                    aria-label={`${isPeeked ? 'Collapse' : 'Expand'} ${turn.run.label} run history`}
                    onClick={() => onTogglePeekRun(runId)}
                  >
                    <Chevron direction={isPeeked ? 'down' : 'right'} />
                  </button>
                ) : (
                  <span className="agent-run-map-turn-toggle agent-run-map-turn-toggle--static" aria-hidden="true">
                    <Chevron direction="down" />
                  </span>
                )}
                <button
                  type="button"
                  className="agent-run-map-turn-link"
                  aria-current={isLocation ? 'location' : undefined}
                  aria-label={`${turn.run.label}: ${turn.requestText}. ${turn.status.label}.${isLocation ? ' You are here.' : ''}`}
                  onClick={() => onNavigateRun(runId, { kind: 'run' })}
                >
                  <span className={`agent-run-map-ordinal${isRevisionNumber(turn.run.displayNumber) ? ' is-revision' : ''}`} aria-hidden="true">{turn.run.displayNumber || <ScheduledCheckGlyph />}</span>
                  <span className="agent-run-map-summary">
                    <span className="agent-run-map-label">{turn.run.label}</span>
                    <span className="agent-run-map-request">{turn.requestText}</span>
                  </span>
                  <span className={`agent-run-map-status ${RUN_STATUS_TONE_CLASS[turn.status.tone]}${turn.status.tone === 'partial' ? ' outcome-partial-mark' : ''}`} aria-hidden="true" />
                </button>
              </div>
              {(attention || documentLabel) && (
                <div className="agent-run-map-turn-meta">
                  {attention && (
                    <span className={`agent-run-map-attention is-${attention.kind}`}>
                      {attention.kind === 'partial' && <span className="outcome-partial-mark" aria-hidden="true" />}
                      {attention.label}
                    </span>
                  )}
                  {documentLabel && (
                    <button
                      type="button"
                      className="agent-run-map-documents"
                      aria-label={`Open ${documentLabel} from ${turn.run.label}`}
                      onClick={() => onOpenRunDocuments(runId)}
                    >
                      {documentLabel}
                    </button>
                  )}
                </div>
              )}
              {/* The body opens and closes in height, so the turns below it slide. Its padding is on the element inside the region, which keeps it in the measured height. */}
              <CollapsiblePresence visible={isExpanded}>
                <div className="agent-run-map-turn-body" id={bodyId}>
                  <ModelUsedLabel className="agent-run-map-model" modelId={turn.run.modelUsed} prefix="Model:" />
                  <RunCard
                    ariaLabel={`${turn.run.label} overview`}
                    artifacts={isFocused ? artifacts : EMPTY_RUN_ARTIFACTS}
                    presentation={isFocused ? focusedPresentation : turn.overview}
                    isProcessing={isFocused ? focusedIsProcessing : turn.run.isProcessing}
                    onPreviewArtifact={onPreviewArtifact}
                    onSelectStage={stage => onNavigateRun(runId, navigationTargetForStage(stage))}
                  />
                </div>
              </CollapsiblePresence>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
