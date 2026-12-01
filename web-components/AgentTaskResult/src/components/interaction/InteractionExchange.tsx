import { useEffect, useMemo, type ReactNode } from 'react';
import type { ThinkingSegment } from '../../types';
import MarkdownRenderer from '../MarkdownRenderer';
import { ThinkingSegments, useReasoningFollowState } from '../result/ThinkingSections';
import { formatTimestampForDisplay, useDateDisplayStyle } from '../../app/display/dateDisplay';
import AttachedFilesDisplay from '../scheduled/AttachedFilesDisplay';
import { formatCheckpointAnswerForDisplay } from '../checkpoint/checkpointAnswer';
import ApprovalRequestDetails from './ApprovalRequestDetails';
import MonitoringRow from './MonitoringRow';
import { parseDecisionsMessage } from './decisionsMessage';
import SubmittedDecisions from './SubmittedDecisions';
import ResponseCountdown from './ResponseCountdown';
import {
  interactionAskerLabel,
  interactionAskerSpeaker,
  interactionResponseLabel,
  interactionResponseSpeaker,
  groupRoutineChecks,
  interactionTranscriptCountdown,
  isApprovalLikeInteraction,
  runControlTone,
  splitReasoningAroundInteractions,
  visibleInteractionResponse,
  type InteractionSpeaker,
  type RunControlTone,
  type UserInteraction,
} from './userInteractions';

// The backend appends the files a user attached to a run note under this exact heading, as one "- <absolute path>" line each (note_with_references in agent_run_control.py). The agent reads that listing; the transcript shows the files as chips instead.
const ATTACHED_REFERENCES_HEADING = "Attached for you to look at (local paths on the user's Mac):";

/** Separates a note's text from the trailing attached-files listing. Text without a well-formed listing comes back unchanged with no paths. */
export function splitAttachedReferences(text: string): { body: string; paths: string[] } {
  const headingIndex = text.lastIndexOf(ATTACHED_REFERENCES_HEADING);
  if (headingIndex < 0 || (headingIndex > 0 && text[headingIndex - 1] !== '\n')) return { body: text, paths: [] };
  const lines = text
    .slice(headingIndex + ATTACHED_REFERENCES_HEADING.length)
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '');
  if (lines.length === 0 || !lines.every(line => line.startsWith('- ') && line.slice(2).trim() !== '')) {
    return { body: text, paths: [] };
  }
  return { body: text.slice(0, headingIndex).trim(), paths: lines.map(line => line.slice(2).trim()) };
}

function NoteWithReferences({ text, children }: { text: string; children: (body: string) => ReactNode }) {
  const { body, paths } = splitAttachedReferences(text);
  return (
    <>
      {body !== '' && children(body)}
      <AttachedFilesDisplay paths={paths} />
    </>
  );
}

export function SpeechBubbleGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4.5 5.5h15v10h-8l-4.5 3.5v-3.5h-2.5z" />
    </svg>
  );
}

export function PersonGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="9" r="3.2" />
      <path d="M5.5 19c.8-3.4 3.4-5 6.5-5s5.7 1.6 6.5 5" />
    </svg>
  );
}

export function PausedGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9 6.5v11M15 6.5v11" />
    </svg>
  );
}

export function YourTurnGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9.2 9.2a2.9 2.9 0 1 1 4.1 2.6c-.8.4-1.3 1.1-1.3 2v.7M12 17.6v.1" />
    </svg>
  );
}

function responseTone(interaction: UserInteraction): 'answer' | 'waiting' | 'negative' | 'neutral' {
  if (interaction.status === 'waiting') return 'waiting';
  if (interaction.status === 'denied' || interaction.status === 'timed_out' || interaction.status === 'canceled') return 'negative';
  if (interaction.kind === 'connection_token' && interaction.status === 'resolved') return 'negative';
  if (interaction.status === 'answered' || interaction.status === 'approved' || interaction.status === 'resolved') return 'answer';
  return 'neutral';
}

export function InteractionExchange({ interaction }: { interaction: UserInteraction }) {
  const dateDisplayStyle = useDateDisplayStyle();
  const askedTime = useMemo(
    () => formatTimestampForDisplay(interaction.askedAt, dateDisplayStyle),
    [interaction.askedAt, dateDisplayStyle],
  );
  const respondedTime = useMemo(
    () => (interaction.respondedAt ? formatTimestampForDisplay(interaction.respondedAt, dateDisplayStyle) : ''),
    [interaction.respondedAt, dateDisplayStyle],
  );
  const tone = responseTone(interaction);
  const recordedResponse = visibleInteractionResponse(interaction);
  // A question's answer is recorded in the compact `Selected:` / `Other:` format the agent reads; the transcript lays it out one selection per line.
  const responseText = recordedResponse && interaction.kind === 'clarification'
    ? formatCheckpointAnswerForDisplay(recordedResponse)
    : recordedResponse;
  const countdown = interactionTranscriptCountdown(interaction);
  // A note that carries the user's checklist decisions is laid out as the decisions it holds, not as the text Basil reads.
  const sentDecisions = interaction.kind === 'guidance' ? parseDecisionsMessage(interaction.prompt) : null;

  // While a pause is waiting, the run-control composer at the bottom is the only surface, so the transcript does not repeat it.
  if (interaction.kind === 'pause' && interaction.status === 'waiting') return null;

  const askerSpeaker = interactionAskerSpeaker(interaction);
  const responseSpeaker = interactionResponseSpeaker(interaction);

  // A command Basil's settings approved had no answer from the reader, so it is one turn: the command, then why it needed no answer. A run can approve many of them, and a second bubble for each would bury the exchanges that were the reader's.
  if (interaction.automatic) {
    return (
      <section
        className="interaction-exchange is-approved is-automatic"
        data-interaction-entry-id={interaction.entryId}
        aria-label={`${interactionAskerLabel(interaction)}. ${interactionResponseLabel(interaction)}`}
      >
        <InteractionTurn speaker={askerSpeaker} tone="neutral" label={interactionAskerLabel(interaction)} time={askedTime}>
          <ApprovalRequestDetails interaction={interaction} />
          <div className="interaction-exchange-response-text interaction-exchange-automatic-reason">
            {recordedResponse ? `${interactionResponseLabel(interaction)}: ${recordedResponse}` : interactionResponseLabel(interaction)}
          </div>
        </InteractionTurn>
      </section>
    );
  }

  return (
    <section
      className={`interaction-exchange is-${interaction.status}`}
      data-interaction-entry-id={interaction.entryId}
      aria-label={`${interactionAskerLabel(interaction)}. ${interactionResponseLabel(interaction)}`}
    >
      <InteractionTurn speaker={askerSpeaker} tone="neutral" label={interactionAskerLabel(interaction)} time={askedTime}>
        {interaction.kind === 'approval' ? (
          <ApprovalRequestDetails interaction={interaction} />
        ) : isApprovalLikeInteraction(interaction) ? (
          <pre className="interaction-exchange-command">{interaction.prompt}</pre>
        ) : sentDecisions ? (
          <SubmittedDecisions decisions={sentDecisions} />
        ) : (
          <div className="interaction-exchange-prompt">
            <NoteWithReferences text={interaction.prompt}>
              {body => <MarkdownRenderer content={body} />}
            </NoteWithReferences>
          </div>
        )}
      </InteractionTurn>
      <InteractionTurn
        speaker={responseSpeaker}
        tone={tone}
        label={interactionResponseLabel(interaction)}
        time={respondedTime}
        waiting={tone === 'waiting'}
        controlTone={runControlTone(interaction)}
      >
        {responseText && (
          <NoteWithReferences text={responseText}>
            {body => <div className="interaction-exchange-response-text">{body}</div>}
          </NoteWithReferences>
        )}
        {countdown && <ResponseCountdown timeLimit={countdown} variant="inline" />}
      </InteractionTurn>
    </section>
  );
}

/** One side of an exchange: app turns sit on the left with the app glyph, user turns on the right with the person glyph. */
function InteractionTurn({
  speaker,
  tone,
  label,
  time,
  waiting = false,
  controlTone = null,
  children,
}: {
  speaker: InteractionSpeaker;
  tone: 'answer' | 'waiting' | 'negative' | 'neutral';
  label: string;
  time: string;
  waiting?: boolean;
  controlTone?: RunControlTone | null;
  children?: ReactNode;
}) {
  return (
    <div className={`interaction-turn is-${speaker} is-${tone}${controlTone && tone === 'waiting' ? ` is-run-control-${controlTone}` : ''}`} data-speaker={speaker}>
      <div className="interaction-turn-heading">
        <span className="interaction-turn-glyph">{speaker === 'user' ? <PersonGlyph /> : <SpeechBubbleGlyph />}</span>
        {waiting && <span className="interaction-exchange-waiting-dot" aria-hidden="true" />}
        <span className="interaction-turn-label">{label}</span>
        {time && <span className="interaction-exchange-time">{time}</span>}
      </div>
      {children}
    </div>
  );
}

/** Exchanges shown on their own, with no reasoning between them. Routine read-only checks are folded into one Monitoring row, as they are beside reasoning. */
export function InteractionExchanges({ interactions }: { interactions: UserInteraction[] }) {
  const blocks = useMemo(
    () => groupRoutineChecks(interactions.map(interaction => ({ type: 'interaction' as const, key: `interaction-${interaction.entryId}`, interaction }))),
    [interactions],
  );
  return (
    <>
      {blocks.map(block => {
        if (block.type === 'monitoring') {
          return (
            <MonitoringRow key={block.key} checks={block.checks}>
              {block.blocks.map(inner => (inner.type === 'interaction' ? <InteractionExchange key={inner.key} interaction={inner.interaction} /> : null))}
            </MonitoringRow>
          );
        }
        return block.type === 'interaction' ? <InteractionExchange key={block.key} interaction={block.interaction} /> : null;
      })}
    </>
  );
}

/** Reasoning passes with any exchanges with the user placed between the passes they interrupted. */
export function ReasoningWithInteractions({
  segments,
  interactions,
  isLive,
  isRunActive,
  collapseForResponse,
  runComplete = false,
}: {
  segments: ThinkingSegment[];
  interactions: UserInteraction[];
  isLive: boolean;
  isRunActive?: boolean;
  collapseForResponse: boolean;
  runComplete?: boolean;
}) {
  const blocks = useMemo(
    () => groupRoutineChecks(splitReasoningAroundInteractions(segments, interactions)),
    [segments, interactions],
  );
  // A run in progress starts with its latest reasoning showing, since that is the clearest sign of progress; a run that has already finished starts folded.
  const follow = useReasoningFollowState((isRunActive ?? isLive) && !runComplete);
  const { setOpen: setFollowOpen } = follow;
  useEffect(() => {
    if (runComplete) setFollowOpen(false);
  }, [runComplete, setFollowOpen]);
  if (interactions.length === 0) {
    return (
      <ThinkingSegments
        segments={segments}
        isLive={isLive}
        isRunActive={isRunActive}
        collapseForResponse={collapseForResponse}
        follow={follow}
      />
    );
  }

  const lastReasoningIndex = blocks.reduce((latest, block, index) => (block.type === 'reasoning' ? index : latest), -1);
  const liveTailIsReasoning = lastReasoningIndex === blocks.length - 1;
  return (
    <div className="reasoning-with-interactions">
      {blocks.map((block, index) => {
        if (block.type === 'monitoring') {
          return (
            <MonitoringRow key={block.key} checks={block.checks}>
              {block.blocks.map(inner => (inner.type === 'interaction'
                ? <InteractionExchange key={inner.key} interaction={inner.interaction} />
                : <ThinkingSegments key={inner.key} segments={inner.segments} isLive={false} isRunActive={false} collapseForResponse={false} follow={follow} followable={false} />))}
            </MonitoringRow>
          );
        }
        if (block.type === 'interaction') {
          return <InteractionExchange key={block.key} interaction={block.interaction} />;
        }
        const isLastReasoning = index === lastReasoningIndex;
        const isTail = isLastReasoning && liveTailIsReasoning;
        return (
          <ThinkingSegments
            key={block.key}
            segments={block.segments}
            isLive={isTail && isLive}
            isRunActive={isTail ? isRunActive : false}
            collapseForResponse={isTail && collapseForResponse}
            follow={follow}
            followable={isLastReasoning}
          />
        );
      })}
    </div>
  );
}
