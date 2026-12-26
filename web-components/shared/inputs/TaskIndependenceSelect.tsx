import TokenizedSelect, { type TokenizedSelectOption } from './TokenizedSelect';
import './task-independence-select.css';

export type IndependenceLevel = 'careful' | 'balanced' | 'independent';

export const INDEPENDENCE_LEVEL_LABELS: Record<IndependenceLevel, string> = {
  careful: 'Careful',
  balanced: 'Balanced',
  independent: 'Independent',
};

const LEVEL_EXPLANATIONS: Record<IndependenceLevel, string> = {
  careful: 'Finish what was asked, then recommend the next step instead of taking it.',
  balanced: 'No extra guidance: Basil decides case by case.',
  independent: 'Take the obvious next step toward your goal without asking, including follow-ups and production steps you asked for.',
};

export const TASK_INDEPENDENCE_TOOLTIP = 'How much Basil does on its own on this task. It guides the agent and does not change what it is allowed to do. Your latest messages outrank it.';

interface TaskIndependenceSelectProps {
  level: IndependenceLevel;
  /** The level Settings gives a task that has none of its own. That option is marked "(default)". */
  defaultLevel: IndependenceLevel;
  /** A change is with the backend. */
  pending?: boolean;
  /** Why the last change did not happen. Shown as the control's tooltip and marks it with an error border. */
  error?: string | null;
  disabled?: boolean;
  onChange: (level: IndependenceLevel) => void;
}

/** A per-task choice of how much the agent does on its own, beside the auto-approve switch. It is a soft setting that changes what the agent is told and grants no permission. */
export default function TaskIndependenceSelect({ level, defaultLevel, pending = false, error = null, disabled = false, onChange }: TaskIndependenceSelectProps) {
  const options: TokenizedSelectOption<IndependenceLevel>[] = (Object.keys(INDEPENDENCE_LEVEL_LABELS) as IndependenceLevel[]).map((value) => ({
    value,
    label: value === defaultLevel ? `${INDEPENDENCE_LEVEL_LABELS[value]} (default)` : INDEPENDENCE_LEVEL_LABELS[value],
    title: LEVEL_EXPLANATIONS[value],
  }));
  return (
    <TokenizedSelect<IndependenceLevel>
      className={`task-independence-select${error ? ' has-error' : ''}`}
      value={level}
      options={options}
      onValueChange={onChange}
      disabled={disabled}
      busy={pending}
      ariaLabel="Independence"
      title={error || TASK_INDEPENDENCE_TOOLTIP}
    />
  );
}
