import type { AnalysisModeFailureDTO } from '../bridge/types';
import { ANALYSIS_MODE_ORDER } from './analysisModes';

export interface AnalysisFailureDescription {
  /** The analysis's display name, such as "Summary", instead of its internal id. */
  modeName: string;
  /** One plain-language sentence saying what went wrong and what to do about it. */
  reason: string;
}

const REASON_BY_CATEGORY: Record<string, string> = {
  transient: 'The model did not respond in time, or the connection was interrupted.',
  authentication: "Basil could not sign in to the model provider. Check that the provider's API key in Settings is valid.",
  output_limit: 'The model ran out of room before it finished writing this analysis.',
  canceled: 'This analysis was canceled before it finished.',
  safety: 'The model provider declined to process part of this meeting.',
  provider: 'The model provider returned an error.',
  internal: 'Something went wrong inside Basil while preparing this analysis.',
};

const FALLBACK_REASON = 'This analysis could not be completed.';

export function describeAnalysisFailure(failure: AnalysisModeFailureDTO): AnalysisFailureDescription {
  const definition = ANALYSIS_MODE_ORDER.find((entry) => entry.id === failure.mode);
  const baseReason = REASON_BY_CATEGORY[failure.category] ?? FALLBACK_REASON;
  return {
    modeName: definition?.displayName ?? failure.mode,
    reason: failure.retryable ? `${baseReason} Trying again usually works.` : baseReason,
  };
}
