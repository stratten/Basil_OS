import { useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react';
import { AnchoredPopoverModal } from '@shared/popover/AnchoredPopoverModal';
import { InlineDeleteConfirm } from '@shared/dialogs/InlineDeleteConfirm';
import { Switch } from '@shared/inputs/Switch';
import AnimatedContentHeight from '@shared/disclosure/AnimatedContentHeight';
import CollapsibleRegion from '@shared/disclosure/CollapsibleRegion';
import ExpandableClamp from '@shared/disclosure/ExpandableClamp';
import ExecutionDisclosureChevron from '@shared/disclosure/ExecutionDisclosureChevron';
import { useListReorderAnimation } from '@shared/motion/useListReorderAnimation';
import type { StandingRule } from '../../services/standingRulesApi';
import { useStandingRules } from '../../store/standingRulesStore';

interface StandingRulesPopoverModalProps {
  rootTaskId: string;
  isOpen: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  focusRuleId?: string | null;
  preferredPlacement?: 'above' | 'below';
  onClose: () => void;
}

function ruleOriginLabel(rule: StandingRule): string {
  if (rule.origin === 'agent_auto') return 'Auto-added';
  if (rule.origin === 'agent_suggested') return rule.scope === 'global' ? 'Global suggestion' : 'Suggested';
  return 'You';
}

export default function StandingRulesPopoverModal({
  rootTaskId,
  isOpen,
  anchorRef,
  focusRuleId = null,
  preferredPlacement = 'above',
  onClose,
}: StandingRulesPopoverModalProps) {
  const { entry, actions } = useStandingRules(rootTaskId);
  const [newTitle, setNewTitle] = useState('');
  const [newBody, setNewBody] = useState('');
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editBody, setEditBody] = useState('');
  const [expandedRuleIds, setExpandedRuleIds] = useState<Record<string, boolean>>({});
  const [showGlobal, setShowGlobal] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [promotedRuleId, setPromotedRuleId] = useState<string | null>(null);
  const [confirmingDeleteRuleId, setConfirmingDeleteRuleId] = useState<string | null>(null);

  const chainListRef = useRef<HTMLUListElement>(null);

  const snapshot = entry.snapshot;
  const maxTitleChars = snapshot?.limits?.max_rule_title_chars ?? 120;
  const maxBodyChars = snapshot?.limits?.max_rule_body_chars ?? 2000;

  const { activeChainRules, suggestedRules, activeGlobalRules } = useMemo(() => {
    const chain = snapshot?.chain_rules ?? [];
    const global = snapshot?.global_rules ?? [];
    return {
      activeChainRules: chain.filter((rule) => rule.state === 'active'),
      suggestedRules: [
        ...chain.filter((rule) => rule.state === 'suggested'),
        ...global.filter((rule) => rule.state === 'suggested'),
      ],
      activeGlobalRules: global.filter((rule) => rule.state === 'active'),
    };
  }, [snapshot]);

  useListReorderAnimation(chainListRef, activeChainRules.map((rule) => rule.id));

  useEffect(() => {
    if (!isOpen) {
      setConfirmingDeleteRuleId(null);
      return;
    }
    if (!focusRuleId) return;
    setExpandedRuleIds((prev) => ({ ...prev, [focusRuleId]: true }));
  }, [isOpen, focusRuleId]);

  function startEdit(rule: StandingRule): void {
    setActionError(null);
    setConfirmingDeleteRuleId(null);
    setEditingRuleId(rule.id);
    setEditTitle(rule.title);
    setEditBody(rule.body);
  }

  function cancelEdit(): void {
    setEditingRuleId(null);
    setEditTitle('');
    setEditBody('');
  }

  async function handleAdd(event: FormEvent): Promise<void> {
    event.preventDefault();
    const trimmedBody = newBody.trim();
    if (!trimmedBody || busyId) return;
    setActionError(null);
    setBusyId('add');
    try {
      await actions.addChainRule({ title: newTitle.trim(), body: trimmedBody, enabled: true });
      setNewTitle('');
      setNewBody('');
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not add standing rule.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveEdit(rule: StandingRule): Promise<void> {
    const trimmedBody = editBody.trim();
    if (!trimmedBody || busyId) return;
    setActionError(null);
    setBusyId(rule.id);
    try {
      if (rule.state === 'suggested') {
        if (rule.scope === 'global') {
          await actions.acceptGlobalRule(rule.id, { title: editTitle.trim(), body: trimmedBody, expected_revision: rule.revision });
        } else {
          await actions.acceptChainRule(rule.id, { title: editTitle.trim(), body: trimmedBody, expected_revision: rule.revision });
        }
      } else {
        await actions.updateChainRule(rule.id, {
          title: editTitle.trim(),
          body: trimmedBody,
          expected_revision: rule.revision,
        });
      }
      cancelEdit();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not save changes.');
    } finally {
      setBusyId(null);
    }
  }

  async function runAction(id: string, work: () => Promise<unknown>): Promise<void> {
    if (busyId) return;
    setActionError(null);
    setBusyId(id);
    try {
      await work();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Standing rules update failed.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmDelete(rule: StandingRule): Promise<void> {
    try {
      await runAction(rule.id, () => actions.deleteChainRule(rule.id));
    } finally {
      setConfirmingDeleteRuleId((current) => (current === rule.id ? null : current));
    }
  }

  const activeCount = activeChainRules.filter((rule) => rule.enabled).length;
  const globalActiveCount = activeGlobalRules.filter((rule) => rule.enabled).length;
  const subtitle = `${activeCount} active for this agent · ${globalActiveCount} global`;

  return (
    <AnchoredPopoverModal
      isOpen={isOpen}
      anchorRef={anchorRef}
      title="Standing Rules"
      subtitle={subtitle}
      width={440}
      preferredPlacement={preferredPlacement}
      onClose={onClose}
      className="standing-rules-popover"
    >
      <p className="standing-rules-popover__precedence">
        Applied every turn: Current message &gt; Rules for this agent &gt; Global rules.
      </p>

      {entry.state === 'error' && (
        <p className="standing-rules-popover__error" role="alert">
          {entry.error}
        </p>
      )}
      {actionError && (
        <p className="standing-rules-popover__error" role="alert">
          {actionError}
        </p>
      )}

      {suggestedRules.length > 0 && (
        <section className="standing-rules-section" aria-label="Pending rule suggestions">
          <h4 className="standing-rules-section__heading">
            Suggested ({suggestedRules.length})
          </h4>
          <ul className="standing-rules-list">
            {suggestedRules.map((rule) => (
              <li key={rule.id} className="standing-rule-card standing-rule-card--suggested">
                <AnimatedContentHeight changeKey={editingRuleId === rule.id}>
                  {editingRuleId === rule.id ? (
                    <div className="standing-rule-editor">
                      <input
                        type="text"
                        className="standing-rule-input"
                        value={editTitle}
                        maxLength={maxTitleChars}
                        placeholder="Short label (optional)"
                        aria-label="Rule title"
                        onChange={(event) => setEditTitle(event.target.value)}
                      />
                      <textarea
                        className="standing-rule-textarea"
                        value={editBody}
                        maxLength={maxBodyChars}
                        rows={3}
                        aria-label="Rule instruction"
                        onChange={(event) => setEditBody(event.target.value)}
                      />
                      <div className="standing-rule-card__actions">
                        <button
                          type="button"
                          className="standing-rule-btn standing-rule-btn--primary"
                          disabled={busyId !== null || !editBody.trim()}
                          onClick={() => void handleSaveEdit(rule)}
                        >
                          {rule.scope === 'global' ? 'Save & promote' : 'Save & add'}
                        </button>
                        <button type="button" className="standing-rule-btn" onClick={cancelEdit}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="standing-rule-card__top">
                        <span className="standing-rule-badge standing-rule-badge--suggested">
                          {ruleOriginLabel(rule)}
                        </span>
                        {rule.title && <strong className="standing-rule-card__title">{rule.title}</strong>}
                      </div>
                      <p className="standing-rule-card__body">{rule.body}</p>
                      {rule.reason && <p className="standing-rule-card__reason">{rule.reason}</p>}
                      <div className="standing-rule-card__actions">
                        <button
                          type="button"
                          className="standing-rule-btn standing-rule-btn--primary"
                          disabled={busyId !== null}
                          onClick={() =>
                            void runAction(rule.id, () =>
                              rule.scope === 'global' ? actions.acceptGlobalRule(rule.id) : actions.acceptChainRule(rule.id),
                            )
                          }
                        >
                          {rule.scope === 'global' ? 'Promote to global' : 'Add rule'}
                        </button>
                        <button type="button" className="standing-rule-btn" disabled={busyId !== null} onClick={() => startEdit(rule)}>
                          Edit
                        </button>
                        <button
                          type="button"
                          className="standing-rule-btn"
                          disabled={busyId !== null}
                          onClick={() =>
                            void runAction(rule.id, () =>
                              rule.scope === 'global' ? actions.dismissGlobalRule(rule.id) : actions.dismissChainRule(rule.id),
                            )
                          }
                        >
                          Dismiss
                        </button>
                      </div>
                    </>
                  )}
                </AnimatedContentHeight>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="standing-rules-section" aria-label="Rules for this agent">
        <h4 className="standing-rules-section__heading">
          Rules for this agent ({activeChainRules.length})
        </h4>
        {activeChainRules.length === 0 ? (
          <p className="standing-rules-empty">
            No rules for this agent yet. Add instructions you want Basil to follow on every turn.
          </p>
        ) : (
          <ul className="standing-rules-list" ref={chainListRef}>
            {activeChainRules.map((rule) => {
              const isLong = rule.body.length > 160;
              const isExpanded = Boolean(expandedRuleIds[rule.id]) || !isLong;
              return (
                <li
                  key={rule.id}
                  data-flip-key={rule.id}
                  className={`standing-rule-card${rule.enabled ? '' : ' standing-rule-card--paused'}${focusRuleId === rule.id ? ' standing-rule-card--focused' : ''}`}
                >
                  <AnimatedContentHeight
                    changeKey={
                      editingRuleId === rule.id
                        ? 'edit'
                        : confirmingDeleteRuleId === rule.id
                          ? 'confirm-delete'
                          : 'view'
                    }
                  >
                    {editingRuleId === rule.id ? (
                      <div className="standing-rule-editor">
                        <input
                          type="text"
                          className="standing-rule-input"
                          value={editTitle}
                          maxLength={maxTitleChars}
                          placeholder="Short label (optional)"
                          aria-label="Rule title"
                          onChange={(event) => setEditTitle(event.target.value)}
                        />
                        <textarea
                          className="standing-rule-textarea"
                          value={editBody}
                          maxLength={maxBodyChars}
                          rows={3}
                          aria-label="Rule instruction"
                          onChange={(event) => setEditBody(event.target.value)}
                        />
                        <div className="standing-rule-card__actions">
                          <button
                            type="button"
                            className="standing-rule-btn standing-rule-btn--primary"
                            disabled={busyId !== null || !editBody.trim()}
                            onClick={() => void handleSaveEdit(rule)}
                          >
                            Save
                          </button>
                          <button type="button" className="standing-rule-btn" onClick={cancelEdit}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="standing-rule-card__top">
                          <div className="standing-rule-card__meta">
                            <span className="standing-rule-badge">{ruleOriginLabel(rule)}</span>
                            {rule.title && <strong className="standing-rule-card__title">{rule.title}</strong>}
                            {!rule.enabled && <span className="standing-rule-paused-tag">Paused</span>}
                          </div>
                          <Switch
                            id={`chain-rule-toggle-${rule.id}`}
                            label=""
                            ariaLabel={rule.title ? `Enable ${rule.title}` : 'Enable rule'}
                            checked={rule.enabled}
                            disabled={busyId !== null}
                            onChange={(checked) =>
                              void runAction(rule.id, () =>
                                actions.updateChainRule(rule.id, { enabled: checked, expected_revision: rule.revision }),
                              )
                            }
                          />
                        </div>
                        {isLong ? (
                          <ExpandableClamp expanded={isExpanded} collapsedLines={3} className="standing-rule-card__body-clamp">
                            <p className="standing-rule-card__body">{rule.body}</p>
                          </ExpandableClamp>
                        ) : (
                          <p className="standing-rule-card__body">{rule.body}</p>
                        )}
                        {isLong && (
                          <button
                            type="button"
                            className="standing-rule-expand-btn"
                            aria-expanded={isExpanded}
                            onClick={() =>
                              setExpandedRuleIds((prev) => ({ ...prev, [rule.id]: !prev[rule.id] }))
                            }
                          >
                            {isExpanded ? 'Show less' : 'Show full rule'}
                          </button>
                        )}
                        {rule.reason && <p className="standing-rule-card__reason">{rule.reason}</p>}
                        {confirmingDeleteRuleId === rule.id ? (
                          <InlineDeleteConfirm
                            className="standing-rule-card__actions"
                            label="Delete this rule?"
                            ariaLabel={rule.title ? `Delete ${rule.title}?` : 'Delete this rule?'}
                            busy={busyId === rule.id}
                            onCancel={() => {
                              if (busyId !== rule.id) setConfirmingDeleteRuleId(null);
                            }}
                            onConfirm={() => void handleConfirmDelete(rule)}
                          />
                        ) : (
                          <div className="standing-rule-card__actions">
                            <button type="button" className="standing-rule-btn" disabled={busyId !== null} onClick={() => startEdit(rule)}>
                              Edit
                            </button>
                            <button
                              type="button"
                              className="standing-rule-btn"
                              disabled={busyId !== null}
                              onClick={() =>
                                void runAction(rule.id, async () => {
                                  await actions.promoteChainRule(rule.id);
                                  setPromotedRuleId(rule.id);
                                })
                              }
                            >
                              {promotedRuleId === rule.id ? 'Promoted' : 'Promote to global'}
                            </button>
                            <button
                              type="button"
                              className="standing-rule-btn standing-rule-btn--danger"
                              disabled={busyId !== null}
                              onClick={() => {
                                setActionError(null);
                                setConfirmingDeleteRuleId(rule.id);
                              }}
                            >
                              Delete
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </AnimatedContentHeight>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <form className="standing-rules-add-form" onSubmit={(event) => void handleAdd(event)}>
        <h4 className="standing-rules-section__heading">Add a rule for this agent</h4>
        <input
          type="text"
          className="standing-rule-input"
          value={newTitle}
          maxLength={maxTitleChars}
          placeholder="Short label (optional)"
          aria-label="New rule title"
          disabled={busyId !== null}
          onChange={(event) => setNewTitle(event.target.value)}
        />
        <textarea
          className="standing-rule-textarea"
          value={newBody}
          maxLength={maxBodyChars}
          rows={2}
          placeholder="e.g. Always cite message dates and keep summaries under 5 bullets."
          aria-label="New rule instruction"
          disabled={busyId !== null}
          onChange={(event) => setNewBody(event.target.value)}
        />
        <div className="standing-rules-add-form__footer">
          <span className="standing-rules-char-count">
            {newBody.length.toLocaleString('en-US')} / {maxBodyChars.toLocaleString('en-US')}
          </span>
          <button
            type="submit"
            className="standing-rule-btn standing-rule-btn--primary"
            disabled={busyId !== null || !newBody.trim()}
          >
            {busyId === 'add' ? 'Adding…' : 'Add rule'}
          </button>
        </div>
      </form>

      <section className="standing-rules-section standing-rules-section--global" aria-label="Inherited global standing rules">
        <button
          type="button"
          className="standing-rules-global-toggle"
          aria-expanded={showGlobal}
          onClick={() => setShowGlobal((open) => !open)}
        >
          <span>Global rules ({globalActiveCount} active)</span>
          <ExecutionDisclosureChevron expanded={showGlobal} color="currentColor" />
        </button>
        <CollapsibleRegion expanded={showGlobal}>
          <div className="standing-rules-global-body">
            {activeGlobalRules.length === 0 ? (
              <p className="standing-rules-empty">
                No global rules set. Manage global rules in Settings → Profile.
              </p>
            ) : (
              <ul className="standing-rules-list">
                {activeGlobalRules.map((rule) => (
                  <li key={rule.id} className={`standing-rule-card${rule.enabled ? '' : ' standing-rule-card--paused'}`}>
                    <div className="standing-rule-card__top">
                      <span className="standing-rule-badge">Global</span>
                      {rule.title && <strong className="standing-rule-card__title">{rule.title}</strong>}
                      {!rule.enabled && <span className="standing-rule-paused-tag">Paused</span>}
                    </div>
                    <p className="standing-rule-card__body">{rule.body}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </CollapsibleRegion>
      </section>
    </AnchoredPopoverModal>
  );
}
