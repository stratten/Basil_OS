import CollapsibleRegion from '@shared/disclosure/CollapsibleRegion';
import type { EmptyViewNotice } from '../emptyViewNotice';
import type { GraphViewResult } from '../pensieveApi';

interface ViewBodyStatusProps {
  result: GraphViewResult | null;
  showSpec: boolean;
  loading: boolean;
  error: string | null;
  visibleNodeCount: number;
  onRetry: () => void;
  /** Why the view may be empty because of its own limits on state, with the action that lifts them. Shown only when nothing is on screen. */
  emptyNotice?: EmptyViewNotice | null;
  onEmptyNoticeAction?: () => void;
}

/** Everything that sits above the view's items: coverage notices, the spec preview, the loading skeleton, errors, and the empty state. */
export default function ViewBodyStatus({ result, showSpec, loading, error, visibleNodeCount, onRetry, emptyNotice = null, onEmptyNoticeAction }: ViewBodyStatusProps) {
  return (
    <>
      {result && result.coverage_warnings.length > 0 && (
        <div className="pensieve-warning-box" role="status">
          <strong className="pensieve-warning-title">Coverage notices</strong>
          <ul className="pensieve-warning-list">
            {result.coverage_warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      <CollapsibleRegion expanded={showSpec && Boolean(result)} className="pensieve-spec-region">
        {result && (
          <pre className="pensieve-spec-preview">{JSON.stringify(result.spec, null, 2)}</pre>
        )}
      </CollapsibleRegion>

      {loading && !result && (
        <div className="pensieve-skeleton-grid" role="status" aria-label="Loading Pensieve">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="pensieve-skeleton-card">
              <div className="pensieve-skeleton-line pensieve-skeleton-line--title" />
              <div className="pensieve-skeleton-line" />
              <div className="pensieve-skeleton-line pensieve-skeleton-line--short" />
            </div>
          ))}
        </div>
      )}
      {error && (
        <div className="pensieve-error-row" role="alert">
          <p className="pensieve-error">{error}</p>
          <button type="button" className="pensieve-btn" onClick={onRetry}>
            Retry
          </button>
        </div>
      )}

      {!loading && !error && result && visibleNodeCount === 0 && (
        <div className="pensieve-empty-notice" role="status">
          <p className="pensieve-status">No matching items for this view.</p>
          {emptyNotice && (
            <>
              <p className="pensieve-status pensieve-empty-notice__why">{emptyNotice.message}</p>
              {onEmptyNoticeAction && (
                <button type="button" className="pensieve-btn pensieve-btn--active" onClick={onEmptyNoticeAction}>
                  {emptyNotice.actionLabel}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}
