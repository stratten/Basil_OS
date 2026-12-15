import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import '@shared/text/rich-text-followup.css';
import type { GraphViewFreshness } from './graphLensApi';

export interface SteeringFeedback {
  summary: string;
  agentTaskId?: string | null;
  isSteeredOverride: boolean;
}

export interface GraphLensSteeringBarProps {
  savedViewId: string | null;
  freshness: GraphViewFreshness | null;
  submitting: boolean;
  progressLabel?: string | null;
  refreshing: boolean;
  feedback: SteeringFeedback | null;
  onSubmitPrompt: (prompt: string) => void;
  onTriggerRefresh: () => void;
  onUndoSteering: () => void;
  onSaveSteeredView: (name: string) => Promise<void>;
  onOpenAgentTask?: (agentTaskId: string) => void;
}

const DISMISS_STORAGE_PREFIX = 'basil.graphLens.freshnessDismissed:';

function formatAgeLabel(ageHours: number | null | undefined): string {
  if (typeof ageHours !== 'number' || !Number.isFinite(ageHours) || ageHours < 1) {
    return 'a while';
  }
  if (ageHours < 36) {
    const hrs = Math.max(1, Math.round(ageHours));
    return hrs === 1 ? '1 hour' : `${hrs} hours`;
  }
  const days = Math.max(2, Math.round(ageHours / 24));
  return `${days} days`;
}

function buildDismissKey(savedViewId: string | null, freshness: GraphViewFreshness | null): string | null {
  if (!savedViewId || !freshness) return null;
  if (freshness.tier === 'external' && freshness.is_stale) {
    return `${DISMISS_STORAGE_PREFIX}${savedViewId}:ext:${freshness.oldest_synced_at ?? freshness.last_refreshed_at ?? 'unknown'}`;
  }
  if (freshness.tier === 'local_derived' && freshness.needs_sweep_offer) {
    return `${DISMISS_STORAGE_PREFIX}${savedViewId}:local:${freshness.last_refreshed_at ?? 'unknown'}:${freshness.newer_local_changes_count}`;
  }
  return null;
}

function isKeyDismissed(key: string | null): boolean {
  if (!key) return false;
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

export default function GraphLensSteeringBar({
  savedViewId,
  freshness,
  submitting,
  progressLabel,
  refreshing,
  feedback,
  onSubmitPrompt,
  onTriggerRefresh,
  onUndoSteering,
  onSaveSteeredView,
  onOpenAgentTask,
}: GraphLensSteeringBarProps) {
  const [input, setInput] = useState('');
  const [savingView, setSavingView] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [showSaveInput, setShowSaveInput] = useState(false);
  const [dismissVersion, setDismissVersion] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const dismissKey = useMemo(() => buildDismissKey(savedViewId, freshness), [savedViewId, freshness]);
  const dismissed = useMemo(() => {
    void dismissVersion;
    return isKeyDismissed(dismissKey);
  }, [dismissKey, dismissVersion]);

  const showExternalBanner = Boolean(
    freshness && freshness.tier === 'external' && freshness.is_stale && !dismissed,
  );
  const showLocalSweepBanner = Boolean(
    freshness && freshness.tier === 'local_derived' && freshness.needs_sweep_offer && !dismissed,
  );

  // Auto-grow composer textarea cleanly within a comfortable dock budget.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 38), 128)}px`;
  }, [input]);

  const handleDismissBanner = () => {
    if (dismissKey) {
      try {
        localStorage.setItem(dismissKey, '1');
      } catch {
        // ignore
      }
      setDismissVersion((v) => v + 1);
    }
  };

  const submitCurrentPrompt = () => {
    const trimmed = input.trim();
    if (!trimmed || submitting) return;
    setInput('');
    onSubmitPrompt(trimmed);
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    submitCurrentPrompt();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submitCurrentPrompt();
    }
  };

  const handleConfirmSave = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = saveName.trim();
    if (!trimmed || savingView) return;
    setSavingView(true);
    try {
      await onSaveSteeredView(trimmed);
      setSaveName('');
      setShowSaveInput(false);
    } finally {
      setSavingView(false);
    }
  };

  return (
    <div className="graph-lens-agent-strip">
      {showExternalBanner && freshness && (
        <div className="graph-lens-freshness-banner" role="status">
          <p className="graph-lens-freshness-banner__text">
            It has been {formatAgeLabel(freshness.age_hours)} since this external data was last refreshed — it may be out of date. Want me to refresh it and build an up-to-date picture?
          </p>
          <div className="graph-lens-freshness-banner__actions">
            <button
              type="button"
              className="graph-lens-btn graph-lens-btn--active"
              disabled={refreshing}
              onClick={onTriggerRefresh}
            >
              {refreshing ? 'Refreshing...' : 'Refresh now'}
            </button>
            <button type="button" className="graph-lens-btn" onClick={handleDismissBanner}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      {showLocalSweepBanner && freshness && (
        <div className="graph-lens-freshness-banner" role="status">
          <p className="graph-lens-freshness-banner__text">
            Showing updated values for the items already in this view, but {freshness.newer_local_changes_count}{' '}
            newer local {freshness.newer_local_changes_count === 1 ? 'change' : 'changes'} may not be included yet. Want me to run a quick full sweep?
          </p>
          <div className="graph-lens-freshness-banner__actions">
            <button
              type="button"
              className="graph-lens-btn graph-lens-btn--active"
              disabled={refreshing}
              onClick={onTriggerRefresh}
            >
              {refreshing ? 'Sweeping...' : 'Run sweep'}
            </button>
            <button type="button" className="graph-lens-btn" onClick={handleDismissBanner}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <div className="graph-lens-steer-feedback" role="status" aria-live="polite">
          <span className="graph-lens-steer-feedback__text">{feedback.summary}</span>
          <div className="graph-lens-steer-feedback__actions">
            {feedback.agentTaskId && onOpenAgentTask && (
              <button
                type="button"
                className="graph-lens-btn graph-lens-btn--subtle"
                onClick={() => onOpenAgentTask(feedback.agentTaskId!)}
              >
                Open task
              </button>
            )}
            {feedback.isSteeredOverride && (
              <>
                <button
                  type="button"
                  className="graph-lens-btn graph-lens-btn--subtle"
                  onClick={onUndoSteering}
                >
                  Undo
                </button>
                <button
                  type="button"
                  className="graph-lens-btn graph-lens-btn--subtle"
                  onClick={() => setShowSaveInput((v) => !v)}
                >
                  Save as view
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {showSaveInput && feedback?.isSteeredOverride && (
        <form className="graph-lens-save-view-row" onSubmit={(e) => void handleConfirmSave(e)}>
          <input
            type="text"
            className="graph-lens-steer-input"
            aria-label="New saved view name"
            placeholder="Name this view (e.g. Cloud First - Miriam)"
            value={saveName}
            disabled={savingView}
            onChange={(e) => setSaveName(e.target.value)}
          />
          <button type="submit" className="graph-lens-btn graph-lens-btn--active" disabled={savingView || !saveName.trim()}>
            {savingView ? 'Saving...' : 'Save'}
          </button>
          <button type="button" className="graph-lens-btn" onClick={() => setShowSaveInput(false)}>
            Cancel
          </button>
        </form>
      )}

      <form
        className="rich-text-composer graph-lens-composer"
        onSubmit={handleSubmit}
        aria-label="Ask Basil to steer or act on this view"
      >
        <div className="rich-text-composer-editor-shell">
          <textarea
            ref={textareaRef}
            rows={1}
            className="rich-text-composer-editor graph-lens-composer__textarea"
            aria-label="Ask Basil about or reshape this view"
            placeholder="Ask Basil to reshape or act on this view — e.g. 'focus on Miriam', 'only open items in table view', or 'start an agent for overdue work'..."
            value={input}
            disabled={submitting}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
          />
        </div>
        <div className="rich-text-composer-actions graph-lens-composer__actions">
          <span className="graph-lens-composer__hint" role="status" aria-live="polite">
            {submitting ? (progressLabel || 'Analyzing request...') : 'Return for new line · ⌘↩ to send'}
          </span>
          <div className="rich-text-composer-actions-end">
            <div className="rich-text-composer-send-control">
              <span className="rich-text-composer-send-shortcut" aria-hidden="true">⌘↩</span>
              <button
                type="submit"
                className="rich-text-composer-send-button"
                aria-label="Ask Basil"
                title={submitting ? (progressLabel || 'Working...') : 'Ask Basil (⌘↩)'}
                disabled={submitting || !input.trim()}
              >
                {submitting ? (
                  <span className="graph-lens-loading-dot graph-lens-loading-dot--on-send" aria-hidden="true" />
                ) : (
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M8 12.5V3.5M8 3.5L4.25 7.25M8 3.5L11.75 7.25"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </button>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
