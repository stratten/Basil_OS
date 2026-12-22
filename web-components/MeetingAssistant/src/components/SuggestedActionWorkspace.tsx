import { useEffect, useRef, useState } from 'react';
import DisclosureSection from '@shared/disclosure/DisclosureSection';
import { prefersReducedMotion } from '@shared/motion/reducedMotion';
import { plainMarkdownText } from '@shared/text/plainMarkdownText';
import { formatClockSeconds } from '@shared/format/formatClockSeconds';
import type { MeetingActionProposalDTO } from '../bridge/types';
import { MeetingMarkdown } from '../lib/markdown';
import { combineProposals, dismissProposal, openProposalAgentTask, openProposalTodo, promoteAllProposalsToTodos, promoteProposalToTodo, restoreProposal, splitProposal, startProposalNow, updateProposal } from '../bridge/meetingBridge';
import { isCombinable, isCombinedAway, isCombinedProposal, isSplittable, suggestedCombinations, MAX_COMBINED_PROPOSALS, MIN_COMBINED_PROPOSALS, type SuggestedCombination } from '../lib/combinableProposals';
import CombineProposalsBar from './CombineProposalsBar';
import { useCombineSelection, type CombineSelectionState } from '../state/useCombineSelection';
import { DEPARTURE_CONFIRM_MS, useDepartingProposals } from './useDepartingProposals';

/** How long a card's body takes to open or close. Matches `meeting-proposal-body-open` and `meeting-proposal-body-close` in meeting-proposal-motion.css. */
const BODY_MOTION_MS = 320;
// Bounds how many recently posted drafts a card remembers for recognizing stale echoes from Swift.
const MAX_TRACKED_SENT_DRAFTS = 200;

function isActiveProposal(proposal: MeetingActionProposalDTO): boolean {
  return !HANDLED_STATUSES.has(proposal.executionStatus) && proposal.executionStatus !== DISMISSED_STATUS;
}

const HANDLED_STATUSES = new Set(['submitted', 'completed', 'added_to_todos']);
const DISMISSED_STATUS = 'dismissed';
const ACTIONABLE_STATUSES = new Set(['proposed', 'failed']);
const AUTO_COLLAPSE_STATUSES = new Set(['submitting', 'starting', 'submitted', 'completed', 'dismissed', 'added_to_todos']);
const TODO_STATUS_LABELS: Record<string, string> = {
  candidate: 'Candidate',
  open: 'Open',
  in_progress: 'In progress',
  ready_for_review: 'Ready for review',
  completed: 'Completed',
  dismissed: 'Dismissed',
  canceled: 'Canceled',
};

interface SuggestedActionWorkspaceProps {
  proposals: MeetingActionProposalDTO[];
  /** Combining choices owned by a parent that outlives this tab. When absent, the workspace keeps its own, which are lost when it unmounts. */
  combineSelection?: CombineSelectionState;
}

export default function SuggestedActionWorkspace({ proposals: allProposals, combineSelection }: SuggestedActionWorkspaceProps) {
  // An original that was combined is shown only through its combination, so it is left out of every list and count below.
  const proposals = allProposals.filter((proposal) => !isCombinedAway(proposal));
  const ownSelection = useCombineSelection('');
  const { selectedIds, setSelectedIds, keptSeparate, setKeptSeparate, title: combineTitle, setTitle: setCombineTitle } = combineSelection ?? ownSelection;
  const departing = useDepartingProposals(proposals, isActiveProposal);
  // A card that was just handled stays where it was, confirms, and fades out before it joins its group, so the cards below it slide up instead of snapping.
  const active = proposals.filter((proposal) => isActiveProposal(proposal) || departing.has(proposal.id));
  const handled = proposals.filter((proposal) => HANDLED_STATUSES.has(proposal.executionStatus) && !departing.has(proposal.id));
  const dismissed = proposals.filter((proposal) => proposal.executionStatus === DISMISSED_STATUS && !departing.has(proposal.id));
  const bulkEligible = proposals.filter((proposal) => (
    ACTIONABLE_STATUSES.has(proposal.executionStatus)
    && proposal.draftPrompt.trim().length > 0
    && !proposalHasTodo(proposal)
  ));
  const [bulkRequested, setBulkRequested] = useState<number | null>(null);
  const [bulkSawSubmitting, setBulkSawSubmitting] = useState(false);
  const submittingCount = proposals.filter((proposal) => proposal.executionStatus === 'submitting').length;

  useEffect(() => {
    if (bulkRequested === null) return;
    if (submittingCount > 0) setBulkSawSubmitting(true);
    if (bulkSawSubmitting && submittingCount === 0) {
      setBulkRequested(null);
      setBulkSawSubmitting(false);
    }
  }, [bulkRequested, bulkSawSubmitting, submittingCount]);

  const combinableIds = new Set(proposals.filter((proposal) => isCombinable(proposal) && !departing.has(proposal.id)).map((proposal) => proposal.id));
  const selectionEnabled = combinableIds.size >= MIN_COMBINED_PROPOSALS;
  const liveSelection = selectedIds.filter((id) => combinableIds.has(id));
  const suggestions = suggestedCombinations(proposals.filter((proposal) => !departing.has(proposal.id)))
    .filter((suggestion) => !keptSeparate.has(suggestion.label.toLowerCase()));
  const originalsByCombination = new Map(
    proposals.filter(isCombinedProposal).map((proposal) => [
      proposal.id,
      (proposal.combinedFromIds ?? []).map((id) => allProposals.find((candidate) => candidate.id === id)?.sourceTask).filter((task): task is string => typeof task === 'string'),
    ]),
  );
  const combine = (ids: string[], title: string) => {
    setSelectedIds([]);
    setCombineTitle('');
    combineProposals(ids.slice(0, MAX_COMBINED_PROPOSALS), title || undefined);
  };
  const toggleSelected = (id: string) => setSelectedIds((current) => (current.includes(id) ? current.filter((existing) => existing !== id) : [...current, id]));

  const showBulk = bulkEligible.length > 0 || bulkRequested !== null;
  const bulkCount = bulkRequested ?? bulkEligible.length;
  const bulkCompleted = bulkRequested === null ? 0 : bulkRequested - submittingCount;

  return (
    <div className={`meeting-suggested-action-workspace${showBulk ? ' has-bulk-action' : ''}`}>
      {proposals.length === 0 && <p className="meeting-proposals-empty-state">No suggested actions for this analysis.</p>}
      {showBulk && (
        <div className="meeting-proposals-bulk-actions">
          <button
            type="button"
            className="meeting-proposals-bulk-button"
            disabled={bulkRequested !== null}
            onClick={() => {
              setBulkRequested(bulkEligible.length);
              setBulkSawSubmitting(false);
              promoteAllProposalsToTodos();
            }}
          >
            {bulkRequested !== null ? `Adding ${bulkCompleted} of ${bulkRequested}…` : `Add all ${bulkCount} to To-Dos`}
          </button>
        </div>
      )}
      <CombineProposalsBar
        selectedCount={liveSelection.length}
        title={combineTitle}
        onTitleChange={setCombineTitle}
        suggestions={suggestions}
        onCombineSelected={(title) => combine(liveSelection, title)}
        onClearSelection={() => setSelectedIds([])}
        onAcceptSuggestion={(suggestion: SuggestedCombination) => combine(suggestion.proposalIds, suggestion.label)}
        onDismissSuggestion={(suggestion: SuggestedCombination) => setKeptSeparate((current) => new Set(current).add(suggestion.label.toLowerCase()))}
      />
      {active.map((proposal) => (
        <ProposalCard
          key={proposal.id}
          proposal={proposal}
          departing={departing.has(proposal.id)}
          includedTasks={originalsByCombination.get(proposal.id)}
          selection={selectionEnabled && combinableIds.has(proposal.id) ? { selected: liveSelection.includes(proposal.id), onToggle: () => toggleSelected(proposal.id) } : undefined}
        />
      ))}
      {handled.length > 0 && (
        <DisclosureSection className="meeting-handled-proposals" summaryClassName="meeting-proposal-group-summary" summary={`Added to To-Dos (${handled.length})`}>
          {handled.map((proposal) => (
            <ProposalCard key={proposal.id} proposal={proposal} />
          ))}
        </DisclosureSection>
      )}
      {dismissed.length > 0 && (
        <DisclosureSection className="meeting-dismissed-proposals" summaryClassName="meeting-proposal-group-summary" summary={`Dismissed (${dismissed.length})`}>
          {dismissed.map((proposal) => (
            <ProposalCard key={proposal.id} proposal={proposal} />
          ))}
        </DisclosureSection>
      )}
    </div>
  );
}

interface ProposalCardSelection {
  selected: boolean;
  onToggle: () => void;
}

function ProposalCard({
  proposal,
  departing = false,
  includedTasks,
  selection,
}: {
  proposal: MeetingActionProposalDTO;
  departing?: boolean;
  /** The titles of the proposals this card combines, when it is a combination. */
  includedTasks?: string[];
  /** Present only while this card can be ticked for combining. */
  selection?: ProposalCardSelection;
}) {
  const [localDraft, setLocalDraft] = useState(proposal.draftPrompt);
  const [manualCollapsed, setManualCollapsed] = useState<boolean | null>(null);
  const autoCollapsed = proposal.executionStatus === 'failed' ? false : AUTO_COLLAPSE_STATUSES.has(proposal.executionStatus);
  const isCollapsed = manualCollapsed ?? autoCollapsed;
  const cardRef = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState(false);
  // The body closes and opens over a short animation instead of appearing and vanishing: it stays mounted while it closes.
  const [lastCollapsed, setLastCollapsed] = useState(isCollapsed);
  const [bodyMotion, setBodyMotion] = useState<'opening' | 'closing' | null>(null);
  if (lastCollapsed !== isCollapsed) {
    setLastCollapsed(isCollapsed);
    setBodyMotion(prefersReducedMotion() ? null : isCollapsed ? 'closing' : 'opening');
  }
  const showBody = !isCollapsed || bodyMotion === 'closing';
  useEffect(() => {
    if (bodyMotion === null) return undefined;
    const timer = setTimeout(() => setBodyMotion(null), BODY_MOTION_MS);
    return () => clearTimeout(timer);
  }, [bodyMotion]);

  // A handled card first holds its confirmation, then fixes its measured height and lets CSS take it to zero, so the cards below slide up.
  useEffect(() => {
    if (!departing) {
      setLeaving(false);
      if (cardRef.current) cardRef.current.style.height = '';
      return undefined;
    }
    const timer = setTimeout(() => {
      const card = cardRef.current;
      if (!card) return;
      card.style.height = `${card.getBoundingClientRect().height}px`;
      void card.offsetHeight;
      setLeaving(true);
      card.style.height = '0px';
    }, DEPARTURE_CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [departing]);
  const status = proposal.executionStatus;
  const hasTodo = proposalHasTodo(proposal);
  const canMutate = ACTIONABLE_STATUSES.has(status) || status === 'submitting' || status === 'starting';
  // The proposed task is only editable until it is submitted; once it is in To-Dos, running, handled, or dismissed, the text is a read-only record.
  const isDraftEditable = ACTIONABLE_STATUSES.has(status);
  const isEditingDraft = isDraftEditable && proposal.isEditingDraft;
  const canStart = localDraft.trim().length > 0 && ACTIONABLE_STATUSES.has(status);
  const canAdd = localDraft.trim().length > 0 && ACTIONABLE_STATUSES.has(status) && !hasTodo;
  // Swift echoes every posted draft back asynchronously, usually one or two keystrokes behind. Adopting a stale echo while the textarea is focused rewrites its value and throws the caret to the end, so echoes of text this card already sent are ignored while editing; any other value (for example after a restore) is adopted.
  const sentDraftsRef = useRef<Set<string>>(new Set());
  const isEditingDraftRef = useRef(isEditingDraft);
  isEditingDraftRef.current = isEditingDraft;
  useEffect(() => {
    if (isEditingDraftRef.current && sentDraftsRef.current.has(proposal.draftPrompt)) return;
    sentDraftsRef.current.clear();
    setLocalDraft(proposal.draftPrompt);
  }, [proposal.draftPrompt]);
  useEffect(() => { setManualCollapsed(null); }, [proposal.executionStatus]);

  return (
    <div
      ref={cardRef}
      className={`meeting-proposal-card${isCollapsed ? ' meeting-proposal-card--collapsed' : ''}${departing ? ' is-departing' : ''}${leaving ? ' is-departing-leave' : ''}`}
      {...(departing ? { inert: '' } : {})}
    >
      <div className="meeting-proposal-card-header">
        {selection && (
          <input
            type="checkbox"
            className="meeting-proposal-select"
            aria-label={`Select "${plainMarkdownText(proposal.sourceTask)}" to combine`}
            checked={selection.selected}
            onChange={selection.onToggle}
          />
        )}
        <button
          type="button"
          className="meeting-proposal-card-disclosure"
          aria-expanded={!isCollapsed}
          onClick={() => setManualCollapsed(!isCollapsed)}
        >
          <svg
            className={`meeting-proposal-card-chevron${isCollapsed ? ' is-collapsed' : ''}`}
            width="12"
            height="12"
            viewBox="0 0 22 22"
            fill="none"
            style={{ transformBox: 'view-box', transformOrigin: 'center' }}
            aria-hidden="true"
          >
            <path d="M7 9l4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <CapabilityIcon capabilityType={proposal.capabilityType} />
          <span className="meeting-proposal-source-task">{plainMarkdownText(proposal.sourceTask)}</span>
          {departing
            ? <span className="meeting-proposal-card-status is-confirmed" role="status">{departureConfirmation(proposal)}</span>
            : compactStatus(proposal) && <span className="meeting-proposal-card-status">{compactStatus(proposal)}</span>}
        </button>
      </div>
      {!departing && (hasTodo || proposal.submittedAgentTaskId) && (
        <div className="meeting-proposal-linked-work" aria-label="Linked work">
          {hasTodo && (
            <div className="meeting-proposal-linked-work-row">
              <span>To-Do{proposal.todoStatus ? `: ${formatTodoStatus(proposal.todoStatus)}` : ''}</span>
              <button type="button" className="meeting-proposal-linked-work-link" onClick={() => openProposalTodo(proposal.todoId!)}>Open To-Do</button>
            </div>
          )}
          {proposal.submittedAgentTaskId && (
            <div className="meeting-proposal-linked-work-row">
              <span>Paprika task{proposal.liveAgentStatus ? `: ${formatAgentStatus(proposal.liveAgentStatus)}` : ''}</span>
              <button type="button" className="meeting-proposal-linked-work-link" onClick={() => openProposalAgentTask(proposal.submittedAgentTaskId!)}>Open in Paprika</button>
            </div>
          )}
        </div>
      )}
      {showBody && (
        <div className={`meeting-proposal-body${bodyMotion ? ` is-${bodyMotion}` : ''}`}>
          <div className="meeting-proposal-body-inner">
            <p className="meeting-proposal-meta">
              <span className="meeting-proposal-capability">{proposal.capabilityType.replace(/_/g, ' ')}</span>
              <span>{Math.round(proposal.confidence * 100)}% confidence</span>
            </p>
            <p className="meeting-proposal-why">{proposal.whyBasilCanHelp}</p>
            {proposal.missingInformation.length > 0 && (
              <p className="meeting-proposal-missing-info">Needs: {proposal.missingInformation.join(', ')}</p>
            )}
            {proposal.sourceContext && (
              <DisclosureSection
                className="meeting-proposal-context"
                summaryWrapped={false}
                summary={(
                  <>
                    <span>Transcript context</span>
                    {proposal.sourceTimestamp !== null && (
                      <time className="meeting-proposal-context-time" dateTime={`PT${proposal.sourceTimestamp}S`}>
                        {formatClockSeconds(proposal.sourceTimestamp, { padMinutes: true })}
                      </time>
                    )}
                  </>
                )}
              >
                <blockquote>{proposal.sourceContext}</blockquote>
              </DisclosureSection>
            )}
            {includedTasks && includedTasks.length > 0 && (
              <DisclosureSection className="meeting-proposal-includes" summary={`Includes ${includedTasks.length} suggestions`}>
                <ol className="meeting-proposal-includes-list">
                  {includedTasks.map((task, index) => <li key={`${index}-${task}`}>{plainMarkdownText(task)}</li>)}
                </ol>
              </DisclosureSection>
            )}
            <section className="meeting-proposal-agent-task" aria-label="Proposed task">
              <span className="meeting-proposal-agent-task-label">Proposed task</span>
              {isEditingDraft ? (
                <textarea
                  className="meeting-proposal-draft-input"
                  value={localDraft}
                  onChange={(event) => {
                    setLocalDraft(event.target.value);
                    sentDraftsRef.current.add(event.target.value);
                    if (sentDraftsRef.current.size > MAX_TRACKED_SENT_DRAFTS) {
                      sentDraftsRef.current.delete(sentDraftsRef.current.values().next().value as string);
                    }
                    updateProposal(proposal.id, { draftPrompt: event.target.value });
                  }}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                      event.preventDefault();
                      updateProposal(proposal.id, { isEditingDraft: false });
                    }
                  }}
                />
              ) : (
                <div
                  className={`meeting-proposal-draft-preview${isDraftEditable ? '' : ' is-read-only'}`}
                  onClick={isDraftEditable ? () => updateProposal(proposal.id, { isEditingDraft: true }) : undefined}
                >
                  <MeetingMarkdown content={proposal.draftPrompt} />
                </div>
              )}
            </section>
            {proposal.lastError && <p className="meeting-proposal-error" role="alert">{proposal.lastError}</p>}
            {proposal.liveAgentStatus && <span className="meeting-proposal-live-status">{proposal.liveAgentStatus}</span>}
            <div className="meeting-proposal-actions">
              {status === 'dismissed' ? (
                <button type="button" className="meeting-proposal-action-secondary" onClick={() => restoreProposal(proposal.id)}>Restore</button>
              ) : canMutate ? (
                <>
                  <button type="button" className="meeting-proposal-action-primary" disabled={!canStart} onClick={() => startProposalNow(proposal.id)}>
                    {status === 'starting' ? 'Starting…' : hasTodo && status === 'failed' ? 'Retry start' : 'Start now'}
                  </button>
                  <button type="button" className="meeting-proposal-action-secondary" disabled={!canAdd} onClick={() => promoteProposalToTodo(proposal.id)}>
                    {status === 'submitting' ? 'Adding…' : hasTodo ? 'In To-Dos' : 'Add to To-Dos'}
                  </button>
                  <button type="button" className="meeting-proposal-action-secondary" disabled={!isDraftEditable} onClick={() => updateProposal(proposal.id, { isEditingDraft: !isEditingDraft })}>
                    {isEditingDraft ? 'Done editing' : 'Edit'}
                  </button>
                  {isSplittable(proposal) && (
                    <button type="button" className="meeting-proposal-action-secondary" onClick={() => splitProposal(proposal.id)}>Split</button>
                  )}
                  <button type="button" className="meeting-proposal-action-dismiss" onClick={() => dismissProposal(proposal.id)}>Dismiss</button>
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function proposalHasTodo(proposal: MeetingActionProposalDTO): boolean {
  return typeof proposal.todoId === 'string' && proposal.todoId.length > 0;
}

function formatTodoStatus(status: string): string {
  return TODO_STATUS_LABELS[status] ?? status.replace(/_/g, ' ').replace(/\b\w/g, character => character.toUpperCase());
}

function formatAgentStatus(status: string): string {
  if (status === 'awaiting_user_input' || status === 'needs_clarification') return 'Needs input';
  return formatTodoStatus(status);
}

/** The short confirmation a card shows while it fades out after being handled. */
function departureConfirmation(proposal: MeetingActionProposalDTO): string {
  if (proposal.executionStatus === 'dismissed') return 'Dismissed';
  if (proposal.executionStatus === 'added_to_todos') return '✓ Added to To-Dos';
  return proposalHasTodo(proposal) ? '✓ Started, in To-Dos' : '✓ Started';
}

function compactStatus(proposal: MeetingActionProposalDTO): string | null {
  const live = proposal.liveAgentStatus;
  if (live === 'awaiting_user_input' || live === 'needs_clarification') return 'Needs input';
  if (live === 'completed' || proposal.executionStatus === 'completed') return 'Completed';
  if (live === 'failed' || proposal.executionStatus === 'failed') return 'Failed';
  if (live === 'processing' || live === 'capturing' || live === 'routing' || proposal.executionStatus === 'submitted') return 'In progress';
  if (proposal.executionStatus === 'submitting') return 'Adding';
  if (proposal.executionStatus === 'starting') return 'Starting';
  if (proposal.executionStatus === 'added_to_todos') return 'In To-Dos';
  return null;
}

function CapabilityIcon({ capabilityType }: { capabilityType: string }) {
  if (capabilityType === 'combined') {
    return <svg className="meeting-proposal-capability-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><rect x="2" y="5.5" width="9" height="8" rx="1.5" /><path d="M5 3h7.5A1.5 1.5 0 0 1 14 4.5V11" strokeLinecap="round" /></svg>;
  }
  if (capabilityType.includes('email')) {
    return <svg className="meeting-proposal-capability-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><rect x="2" y="3.5" width="12" height="9" rx="1.5" /><path d="m2.8 4.5 5.2 4 5.2-4" strokeLinejoin="round" /></svg>;
  }
  if (capabilityType.includes('calendar')) {
    return <svg className="meeting-proposal-capability-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><rect x="2.2" y="3.5" width="11.6" height="10" rx="1.5" /><path d="M5 1.8v3M11 1.8v3M2.5 6.3h11" /></svg>;
  }
  return <svg className="meeting-proposal-capability-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M6.2 1.5c.4 2.5 1.7 3.8 4.2 4.2-2.5.4-3.8 1.7-4.2 4.2-.4-2.5-1.7-3.8-4.2-4.2 2.5-.4 3.8-1.7 4.2-4.2Zm5.2 7.2c.2 1.5 1 2.3 2.5 2.5-1.5.2-2.3 1-2.5 2.5-.2-1.5-1-2.3-2.5-2.5 1.5-.2 2.3-1 2.5-2.5Z" /></svg>;
}
