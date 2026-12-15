import { useMemo, useState } from 'react';
import type { StandingRule } from '../../services/standingRulesApi';
import { useStandingRules } from '../../store/standingRulesStore';
import { openStandingRulesPopover } from '../../store/standingRulesViewStore';

interface StandingRuleTurnCalloutProps {
  rootTaskId: string;
  agentTaskId: string;
}

/**
 * Compact inline turn annotation for agent-added standing rules (with one-click Undo / Edit / Re-add) and agent-suggested chain or global rules (with Add rule / Promote to global / Edit / Dismiss).
 */
export default function StandingRuleTurnCallout({ rootTaskId, agentTaskId }: StandingRuleTurnCalloutProps) {
  const { entry, actions } = useStandingRules(rootTaskId);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const turnRules = useMemo<StandingRule[]>(() => {
    const chain = entry.snapshot?.chain_rules ?? [];
    const global = entry.snapshot?.global_rules ?? [];
    const matchingChain = chain.filter(
      (rule) =>
        rule.source_agent_task_id === agentTaskId
        && (
          (rule.origin === 'agent_auto' && (rule.state === 'active' || rule.state === 'undone'))
          || (rule.origin === 'agent_suggested' && rule.state === 'suggested')
        ),
    );
    const matchingGlobal = global.filter(
      (rule) =>
        rule.source_agent_task_id === agentTaskId
        && rule.origin === 'agent_suggested'
        && rule.state === 'suggested',
    );
    return [...matchingChain, ...matchingGlobal];
  }, [entry.snapshot, agentTaskId]);

  if (turnRules.length === 0) return null;

  async function runAction(ruleId: string, work: () => Promise<unknown>): Promise<void> {
    if (busyId) return;
    setError(null);
    setBusyId(ruleId);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Standing rule action failed.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="standing-rule-turn-callouts" aria-label="Standing rule updates from this turn">
      {error && (
        <p className="standing-rule-turn-callout__error" role="alert">
          {error}
        </p>
      )}
      {turnRules.map((rule) => {
        const isAuto = rule.origin === 'agent_auto';
        const isUndone = rule.state === 'undone';
        const isGlobalSuggestion = rule.scope === 'global' && rule.state === 'suggested';
        const badgeText = isAuto
          ? (isUndone ? 'Rule undone' : 'Rule added')
          : (isGlobalSuggestion ? 'Suggested global rule' : 'Suggested rule');

        return (
          <div
            key={rule.id}
            className={`standing-rule-turn-callout${isUndone ? ' standing-rule-turn-callout--undone' : ''}`}
            role="region"
            aria-label={badgeText}
          >
            <div className="standing-rule-turn-callout__content">
              <div className="standing-rule-turn-callout__header">
                <span className={`standing-rule-badge${rule.state === 'suggested' ? ' standing-rule-badge--suggested' : ''}`}>
                  {badgeText}
                </span>
                {rule.title && <strong className="standing-rule-turn-callout__title">{rule.title}</strong>}
              </div>
              <p className="standing-rule-turn-callout__body">{rule.body}</p>
              {rule.reason && <p className="standing-rule-turn-callout__reason">{rule.reason}</p>}
            </div>
            <div className="standing-rule-turn-callout__actions">
              {isAuto && !isUndone && (
                <>
                  <button
                    type="button"
                    className="standing-rule-btn"
                    disabled={busyId !== null}
                    onClick={() => void runAction(rule.id, () => actions.undoChainRule(rule.id))}
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    className="standing-rule-btn"
                    disabled={busyId !== null}
                    onClick={() => openStandingRulesPopover(rootTaskId, { focusRuleId: rule.id, source: 'callout' })}
                  >
                    Edit
                  </button>
                </>
              )}
              {isAuto && isUndone && (
                <button
                  type="button"
                  className="standing-rule-btn standing-rule-btn--primary"
                  disabled={busyId !== null}
                  onClick={() => void runAction(rule.id, () => actions.acceptChainRule(rule.id))}
                >
                  Re-add
                </button>
              )}
              {rule.state === 'suggested' && (
                <>
                  <button
                    type="button"
                    className="standing-rule-btn standing-rule-btn--primary"
                    disabled={busyId !== null}
                    onClick={() =>
                      void runAction(rule.id, () =>
                        isGlobalSuggestion ? actions.acceptGlobalRule(rule.id) : actions.acceptChainRule(rule.id),
                      )
                    }
                  >
                    {isGlobalSuggestion ? 'Promote to global' : 'Add rule'}
                  </button>
                  <button
                    type="button"
                    className="standing-rule-btn"
                    disabled={busyId !== null}
                    onClick={() => openStandingRulesPopover(rootTaskId, { focusRuleId: rule.id, source: 'callout' })}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="standing-rule-btn"
                    disabled={busyId !== null}
                    onClick={() =>
                      void runAction(rule.id, () =>
                        isGlobalSuggestion ? actions.dismissGlobalRule(rule.id) : actions.dismissChainRule(rule.id),
                      )
                    }
                  >
                    Dismiss
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
