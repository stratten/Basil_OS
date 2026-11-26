import { describe, expect, it } from 'vitest';
import type { AnalysisModeFailureDTO } from '../bridge/types';
import { describeAnalysisFailure } from './analysisFailures';

function failure(overrides: Partial<AnalysisModeFailureDTO>): AnalysisModeFailureDTO {
  return { id: 'summary', mode: 'summary', category: 'internal', message: 'boom', retryable: false, ...overrides };
}

describe('describeAnalysisFailure', () => {
  it('names the analysis by its display name rather than its id', () => {
    expect(describeAnalysisFailure(failure({ mode: 'action_items' })).modeName).toBe('Action Items');
  });

  it('keeps an unknown mode id readable instead of dropping it', () => {
    expect(describeAnalysisFailure(failure({ mode: 'brand_new_mode' })).modeName).toBe('brand_new_mode');
  });

  it('explains a retryable timeout in plain language and says trying again helps', () => {
    const description = describeAnalysisFailure(failure({ category: 'transient', retryable: true }));
    expect(description.reason).toBe('The model did not respond in time, or the connection was interrupted. Trying again usually works.');
  });

  it('does not suggest retrying a failure that cannot be retried', () => {
    expect(describeAnalysisFailure(failure({ category: 'safety' })).reason).not.toContain('Trying again');
  });

  it('falls back to a generic sentence for an unknown category', () => {
    expect(describeAnalysisFailure(failure({ category: 'something_new' })).reason).toBe('This analysis could not be completed.');
  });
});
