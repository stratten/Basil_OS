import type { ResultSeverity } from '../../types';

export type TurnStatus = 'success' | 'partial' | 'failed' | 'active' | 'superseded';

export interface TurnStatusInput {
  status?: string;
  outcome?: string;
  errorMessage?: string;
  resultSeverity?: ResultSeverity;
  verificationStatus?: 'pending' | 'resolved';
}

const ACTIVE_STATUSES = new Set(['capturing', 'routing', 'processing', 'awaitingInput', 'paused']);

export const TURN_STATUS_LABELS: Record<TurnStatus, string> = {
  success: 'Completed',
  partial: 'Partial result',
  failed: 'Failed',
  active: 'In progress',
  superseded: 'Superseded',
};

// Precedence matches deriveAgentRunPresentation's terminalState so a turn label and its rail agree.
export function resolveTurnStatus({ status, outcome, errorMessage, resultSeverity, verificationStatus }: TurnStatusInput): TurnStatus {
  const normalizedStatus = status?.trim() ?? '';
  const normalizedOutcome = outcome?.trim().toLowerCase() ?? '';
  if (ACTIVE_STATUSES.has(normalizedStatus)) return 'active';
  // A turn the reader replaced with a newer follow-up before it finished. It was stopped on purpose, so it is not a failure.
  if (normalizedOutcome === 'superseded') return 'superseded';
  if (verificationStatus === 'pending' && normalizedStatus !== 'canceled') return 'active';
  if (normalizedOutcome === 'partial' || normalizedOutcome === 'completed_with_warnings' || normalizedStatus === 'partial') {
    return 'partial';
  }
  if (normalizedStatus === 'failed' || normalizedStatus === 'canceled' || normalizedOutcome === 'failure') return 'failed';
  if (errorMessage) return resultSeverity === 'warning' ? 'partial' : 'failed';
  return 'success';
}
