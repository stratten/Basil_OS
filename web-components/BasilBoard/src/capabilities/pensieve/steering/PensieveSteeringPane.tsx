import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react';
import '@shared/text/rich-text-followup.css';
import ComposerSendButton from '@shared/text/ComposerSendButton';
import NativeSymbolIcon from '../../../components/NativeSymbolIcon';
import { useTodoWorkspacePaneResize, TODO_WORKSPACE_PANE_MIN_WIDTH } from '../../../todos/useTodoWorkspacePaneResize';
import type { GraphViewFreshness } from '../pensieveApi';
import type { SteeringTranscriptState } from './pensieveSteeringTranscript';
import PensieveSteeringTranscriptView from './PensieveSteeringTranscriptView';
import { useAskBeforeDelegating } from './useAskBeforeDelegating';
import './PensieveSteeringPane.css';

export interface PensieveSteeringPaneProps {
  transcript: SteeringTranscriptState;
  isSubmitting: boolean;
  savedViewId: string | null;
  freshness: GraphViewFreshness | null;
  refreshing: boolean;
  onSubmitPrompt: (prompt: string, options: { confirmBeforeDelegating: boolean }) => void;
  onStartDelegation: (proposalId: string) => void;
  onDismissDelegation: (proposalId: string) => void;
  onMarkReplyDraft: (draftId: string, status: 'sent' | 'dismissed') => void;
  onStartNewConversation: () => void;
  onTriggerRefresh: () => void;
  onUndoSteering: () => void;
  onSaveSteeredView: (name: string) => Promise<void>;
  onOpenAgentTask: (agentTaskId: string) => void;
}

const DISMISS_STORAGE_PREFIX = 'basil.pensieve.freshnessDismissed:';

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

export default function PensieveSteeringPane({
  transcript,
  isSubmitting,
  savedViewId,
  freshness,
  refreshing,
  onSubmitPrompt,
  onStartDelegation,
  onDismissDelegation,
  onMarkReplyDraft,
  onStartNewConversation,
  onTriggerRefresh,
  onUndoSteering,
  onSaveSteeredView,
  onOpenAgentTask,
}: PensieveSteeringPaneProps) {
  const paneResize = useTodoWorkspacePaneResize();
  const [isExpanded, setIsExpanded] = useState(true);
  const [input, setInput] = useState('');
  const [dismissVersion, setDismissVersion] = useState(0);
  const [askBeforeDelegating, setAskBeforeDelegating] = useAskBeforeDelegating();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const transcriptRef = useRef<HTMLDivElement | null>(null);

  const dismissKey = useMemo(() => buildDismissKey(savedViewId, freshness), [savedViewId, freshness]);
  const dismissed = useMemo(() => {
    void dismissVersion;
    return isKeyDismissed(dismissKey);
  }, [dismissKey, dismissVersion]);
  const showExternalBanner = Boolean(freshness && freshness.tier === 'external' && freshness.is_stale && !dismissed);
  const showLocalSweepBanner = Boolean(
    freshness && freshness.tier === 'local_derived' && freshness.needs_sweep_offer && !dismissed,
  );

  const activeProgressLabel = useMemo(() => {
    const active = transcript.entries.find((entry) => entry.kind === 'turn' && entry.id === transcript.activeTurnId);
    return active && active.kind === 'turn' ? active.progressLabel : null;
  }, [transcript]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 38), 160)}px`;
  }, [input, isExpanded]);

  useEffect(() => {
    const el = transcriptRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [transcript.entries, isExpanded]);

  const handleDismissBanner = () => {
    if (!dismissKey) return;
    try {
      localStorage.setItem(dismissKey, '1');
    } catch {
      // Storage can be unavailable in private contexts; the banner then reappears next session.
    }
    setDismissVersion((v) => v + 1);
  };

  const submitCurrentPrompt = () => {
    const trimmed = input.trim();
    if (!trimmed || isSubmitting) return;
    setInput('');
    onSubmitPrompt(trimmed, { confirmBeforeDelegating: askBeforeDelegating });
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    submitCurrentPrompt();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submitCurrentPrompt();
    }
  };

  return (
    <aside
      className={`pensieve-steer-pane${isExpanded ? '' : ' pensieve-steer-pane--collapsed'}${paneResize.isResizing ? ' pensieve-steer-pane--resizing' : ''}`}
      style={{ '--pensieve-steer-pane-width': `${paneResize.width}px` } as CSSProperties}
      aria-label="Pensieve assistant"
    >
      {isExpanded && (
        <div
          className="pensieve-steer-pane__resize-handle"
          role="separator"
          tabIndex={0}
          aria-label="Resize Pensieve assistant"
          aria-orientation="vertical"
          aria-valuemin={TODO_WORKSPACE_PANE_MIN_WIDTH}
          aria-valuemax={paneResize.maximumWidth}
          aria-valuenow={paneResize.width}
          {...paneResize.resizeHandleProps}
        />
      )}
      <header className="pensieve-steer-pane__header">
        <button
          type="button"
          className="pensieve-steer-pane__collapse"
          onClick={() => setIsExpanded((current) => !current)}
          aria-expanded={isExpanded}
          aria-label={isExpanded ? 'Collapse Pensieve assistant' : 'Expand Pensieve assistant'}
          title={isExpanded ? 'Collapse assistant' : 'Expand assistant'}
        >
          <NativeSymbolIcon name={isExpanded ? 'conversationSidebar' : 'conversationSidebarExpand'} size={14} />
        </button>
        {isExpanded && (
          <>
            <h3 className="pensieve-steer-pane__title">Pensieve assistant</h3>
            <button
              type="button"
              className="pensieve-btn pensieve-btn--subtle"
              disabled={isSubmitting || transcript.entries.length === 0}
              onClick={onStartNewConversation}
            >
              New conversation
            </button>
          </>
        )}
      </header>
      {isExpanded && (
        <>
          {showExternalBanner && freshness && (
            <div className="pensieve-freshness-banner" role="status">
              <p className="pensieve-freshness-banner__text">
                It has been {formatAgeLabel(freshness.age_hours)} since this external data was last refreshed — it may be out of date. Want me to refresh it and build an up-to-date picture?
              </p>
              <div className="pensieve-freshness-banner__actions">
                <button type="button" className="pensieve-btn pensieve-btn--active" disabled={refreshing} onClick={onTriggerRefresh}>
                  {refreshing ? 'Refreshing...' : 'Refresh now'}
                </button>
                <button type="button" className="pensieve-btn" onClick={handleDismissBanner}>
                  Dismiss
                </button>
              </div>
            </div>
          )}
          {showLocalSweepBanner && freshness && (
            <div className="pensieve-freshness-banner" role="status">
              <p className="pensieve-freshness-banner__text">
                Showing updated values for the items already in this view, but {freshness.newer_local_changes_count}{' '}
                newer local {freshness.newer_local_changes_count === 1 ? 'change' : 'changes'} may not be included yet. Want me to run a quick full sweep?
              </p>
              <div className="pensieve-freshness-banner__actions">
                <button type="button" className="pensieve-btn pensieve-btn--active" disabled={refreshing} onClick={onTriggerRefresh}>
                  {refreshing ? 'Sweeping...' : 'Run sweep'}
                </button>
                <button type="button" className="pensieve-btn" onClick={handleDismissBanner}>
                  Dismiss
                </button>
              </div>
            </div>
          )}
          <div ref={transcriptRef} className="pensieve-steer-pane__transcript">
            <PensieveSteeringTranscriptView
              transcript={transcript}
              isSubmitting={isSubmitting}
              onUndoSteering={onUndoSteering}
              onSaveSteeredView={onSaveSteeredView}
              onOpenAgentTask={onOpenAgentTask}
              onStartDelegation={onStartDelegation}
              onDismissDelegation={onDismissDelegation}
              onMarkReplyDraft={onMarkReplyDraft}
            />
          </div>
          <form className="rich-text-composer pensieve-composer" onSubmit={handleSubmit} aria-label="Ask Basil to steer or act on this view">
            <div className="rich-text-composer-editor-shell">
              <textarea
                ref={textareaRef}
                rows={1}
                className="rich-text-composer-editor pensieve-composer__textarea"
                aria-label="Ask Basil about or reshape this view"
                placeholder="Ask about this view or describe what to show..."
                value={input}
                disabled={isSubmitting}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
              />
            </div>
            <div className="rich-text-composer-actions pensieve-composer__actions">
              {isSubmitting ? (
                <span className="pensieve-composer__hint" role="status" aria-live="polite">
                  {activeProgressLabel || 'Analyzing request...'}
                </span>
              ) : (
                <span className="pensieve-composer__ask-first">
                  <label className="pensieve-composer__ask-first-label">
                    <input
                      type="checkbox"
                      checked={askBeforeDelegating}
                      onChange={(event) => setAskBeforeDelegating(event.target.checked)}
                    />
                    <span>Ask before starting agents</span>
                  </label>
                  <button
                    type="button"
                    className="pensieve-composer__ask-first-help"
                    aria-label="About asking before starting agents"
                    title="When this is on, Basil can reshape and answer questions about this view, but offers an agent instead of starting one. You press Start to run it. Turn it off to let Basil start agents on its own."
                  >
                    ?
                  </button>
                </span>
              )}
              <div className="rich-text-composer-actions-end">
                <div className="rich-text-composer-send-control">
                  <ComposerSendButton
                    onClick={submitCurrentPrompt}
                    disabled={isSubmitting || !input.trim()}
                    title={isSubmitting ? (activeProgressLabel || 'Working...') : 'Ask Basil (⌘↩)'}
                    ariaLabel="Ask Basil"
                  >
                    {isSubmitting ? <span className="pensieve-loading-dot pensieve-loading-dot--on-send" aria-hidden="true" /> : undefined}
                  </ComposerSendButton>
                  <span className="rich-text-composer-send-shortcut chats-send-shortcut" title="Command-Return sends" aria-label="Command-Return sends">
                    <span>⌘</span>
                    <span>↩</span>
                  </span>
                </div>
              </div>
            </div>
          </form>
        </>
      )}
    </aside>
  );
}
