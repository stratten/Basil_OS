import type { MeetingActionProposalDTO } from '../bridge/types';

/** The most proposals one combination can hold. Matches `MAX_COMBINED_PROPOSALS` in the backend. */
export const MAX_COMBINED_PROPOSALS = 12;

/** The fewest proposals one combination can hold. Matches `MIN_COMBINED_PROPOSALS` in the backend. */
export const MIN_COMBINED_PROPOSALS = 2;

export function isCombinedProposal(proposal: MeetingActionProposalDTO): boolean {
  return (proposal.combinedFromIds?.length ?? 0) > 0;
}

/** An original that was combined is shown only through its combination. */
export function isCombinedAway(proposal: MeetingActionProposalDTO): boolean {
  return typeof proposal.combinedIntoId === 'string' && proposal.combinedIntoId.length > 0;
}

/** A proposal can be folded into a combination only while nothing has been done with it and it is not itself a combination. */
export function isCombinable(proposal: MeetingActionProposalDTO): boolean {
  return (
    proposal.executionStatus === 'proposed'
    && !proposal.todoId
    && !proposal.submittedAgentTaskId
    && !isCombinedAway(proposal)
    && !isCombinedProposal(proposal)
  );
}

/** A combination can be split back only while it has no To-Do and no task, which is also when the backend allows it. */
export function isSplittable(proposal: MeetingActionProposalDTO): boolean {
  return (
    isCombinedProposal(proposal)
    && (proposal.executionStatus === 'proposed' || proposal.executionStatus === 'failed')
    && !proposal.todoId
    && !proposal.submittedAgentTaskId
  );
}

export interface SuggestedCombination {
  /** The label the analysis model gave the group; also the title of the combination if accepted. */
  label: string;
  proposalIds: string[];
}

/** Groups of two or more combinable proposals that the analysis model labeled as belonging together, in the order the groups first appear. */
export function suggestedCombinations(proposals: MeetingActionProposalDTO[]): SuggestedCombination[] {
  const groups = new Map<string, SuggestedCombination>();
  for (const proposal of proposals) {
    const label = proposal.relatedGroupLabel?.trim();
    if (!label || !isCombinable(proposal)) continue;
    const key = label.toLowerCase();
    const existing = groups.get(key);
    if (existing) existing.proposalIds.push(proposal.id);
    else groups.set(key, { label, proposalIds: [proposal.id] });
  }
  return Array.from(groups.values())
    .filter((group) => group.proposalIds.length >= MIN_COMBINED_PROPOSALS)
    .map((group) => ({ ...group, proposalIds: group.proposalIds.slice(0, MAX_COMBINED_PROPOSALS) }));
}
