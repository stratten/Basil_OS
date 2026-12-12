import CollapsiblePresence from '@shared/disclosure/CollapsiblePresence';
import ExpandableList from '@shared/disclosure/ExpandableList';
import type { DerivedAgentTaskArtifacts } from '../artifacts/artifactDerivation';
import { PausedGlyph, SpeechBubbleGlyph, YourTurnGlyph } from '../interaction/InteractionExchange';
import { interactionResponseLabel, interactionSummary, runControlStageClass, runControlTone } from '../interaction/userInteractions';
import type { AgentRunOverviewPresentation, AgentRunOverviewStage, AgentRunStage } from './agentRunPresentation';
import { useArrivalReveal } from './useArrivalReveal';

// A run that produced many documents would otherwise push the preview and the rest of the overview off screen.
const RUN_CARD_DOCUMENTS_COLLAPSED_COUNT = 5;

export const EMPTY_RUN_ARTIFACTS: DerivedAgentTaskArtifacts = {
  all: [],
  produced: [],
  retrieved: [],
  ungrouped: [],
};

export function RunStageGlyph({ stage }: { stage: Pick<AgentRunStage, 'kind' | 'state' | 'interaction'> }) {
  if (stage.kind === 'interaction') {
    if (stage.interaction?.kind === 'pause' || stage.interaction?.kind === 'connection_lost') return <PausedGlyph />;
    return stage.state === 'waiting' && !runControlTone(stage.interaction) ? <YourTurnGlyph /> : <SpeechBubbleGlyph />;
  }
  if (stage.state === 'failed') {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17" /></svg>;
  }
  if (stage.kind === 'artifact') {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3.5h8l4 4v13H6zM14 3.5v5h4" /></svg>;
  }
  if (stage.state === 'completed') {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4.2 4.2L19 7.5" /></svg>;
  }
  if (stage.kind === 'tool') {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16" /></svg>;
  }
  return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7" /><path d="M12 8v4l2.5 2.5" /></svg>;
}

function RunStageContent({ stage, terminalStateLabel }: {
  stage: AgentRunOverviewStage;
  terminalStateLabel: string;
}) {
  return (
    <>
      <span className="run-card-stage-glyph" aria-hidden="true"><RunStageGlyph stage={stage} /></span>
      <span className="run-card-stage-label">{stage.label}</span>
      {stage.kind === 'outcome' ? (
        <span className="run-card-stage-evidence">{terminalStateLabel}</span>
      ) : stage.kind === 'interaction' && stage.interaction ? (
        <span className="run-card-stage-evidence" title={interactionSummary(stage.interaction)}>
          {stage.state === 'waiting' && !runControlTone(stage.interaction) && <span className="run-card-your-turn">Your turn</span>}
          {interactionResponseLabel(stage.interaction)}
        </span>
      ) : stage.state === 'waiting' ? (
        <span className="run-card-stage-evidence">
          <span className="run-card-your-turn">Your turn</span>
          Waiting on you
        </span>
      ) : stage.artifactCount > 0 ? (
        <span className="run-card-stage-evidence">{stage.artifactCount} document{stage.artifactCount === 1 ? '' : 's'}</span>
      ) : null}
    </>
  );
}

export function RunCard({
  artifacts,
  presentation,
  isProcessing,
  onPreviewArtifact,
  onSelectStage,
  ariaLabel = 'Run overview',
}: {
  artifacts: DerivedAgentTaskArtifacts;
  presentation: AgentRunOverviewPresentation;
  isProcessing: boolean;
  onPreviewArtifact: (artifactId: string) => void;
  onSelectStage?: (stage: AgentRunOverviewStage) => void;
  ariaLabel?: string;
}) {
  // A step that arrives while the card is on screen opens in, so the steps and everything below them slide instead of jumping. Steps present when the card first appears are shown at once.
  const revealedStageIds = useArrivalReveal(presentation.stages.map(stage => stage.id));
  const terminalStateLabel = isProcessing
    ? 'Working now'
    : presentation.terminalState === 'completed'
      ? 'Ready for review'
      : presentation.stoppedByUser
        ? 'Stopped by you'
        : 'Needs attention';

  return (
    <section className="run-card" aria-label={ariaLabel}>
      {presentation.stages.length > 0 ? (
        <ol className="run-card-stages">
          {presentation.stages.map(stage => {
            const stageClassName = `run-card-stage run-card-stage--${stage.kind} is-${stage.state}${runControlStageClass(stage)}`;
            // The row's own padding sits on the element inside the collapsing region, never on the list item, so the region's measured height includes it and nothing snaps when it finishes opening.
            return (
              <li className="run-card-stage-item" key={stage.id}>
                <CollapsiblePresence visible={revealedStageIds.has(stage.id)}>
                  {onSelectStage ? (
                    <button
                      type="button"
                      className={`${stageClassName} run-card-stage--navigable`}
                      onClick={() => onSelectStage(stage)}
                    >
                      <RunStageContent stage={stage} terminalStateLabel={terminalStateLabel} />
                    </button>
                  ) : (
                    <div className={stageClassName}>
                      <RunStageContent stage={stage} terminalStateLabel={terminalStateLabel} />
                    </div>
                  )}
                </CollapsiblePresence>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="run-card-empty">{isProcessing ? 'Waiting for the first meaningful stage.' : 'No high-level stages were recorded.'}</p>
      )}
      {artifacts.produced.length > 0 && (
        <div className="run-card-artifacts" aria-label="Created documents">
          <ExpandableList
            collapsedCount={RUN_CARD_DOCUMENTS_COLLAPSED_COUNT}
            contentClassName="run-card-artifacts__items"
            showAllLabel={total => `Show all ${total} documents`}
          >
            {artifacts.produced.map(artifact => (
              <button className="run-card-artifact" type="button" key={artifact.artifactId} onClick={() => onPreviewArtifact(artifact.artifactId)} aria-label={`Preview ${artifact.displayName}`}>
                <RunStageGlyph stage={{ kind: 'artifact', state: 'completed' }} />
                <span>{artifact.displayName}</span>
                {artifact.review && artifact.review.revisionCount > 1 && (
                  <span className="run-card-artifact-badge">v{artifact.review.revisionCount}</span>
                )}
              </button>
            ))}
          </ExpandableList>
        </div>
      )}
    </section>
  );
}
