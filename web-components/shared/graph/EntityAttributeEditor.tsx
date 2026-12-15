import { useState } from 'react';
import TokenizedSelect from '../inputs/TokenizedSelect';
import { setGraphEntityAttribute } from './entityGraphApi';
import type { GraphAttribute } from './types';

const PRIORITY_OPTIONS = [
  { value: '', label: 'Unset' },
  { value: 'low', label: 'Low' },
  { value: 'normal', label: 'Normal' },
  { value: 'high', label: 'High' },
  { value: 'urgent', label: 'Urgent' },
] as const;

const SEVERITY_OPTIONS = [
  { value: '', label: 'Unset' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'critical', label: 'Critical' },
] as const;

export interface EntityAttributeEditorProps {
  entityId: string;
  attributes: GraphAttribute[];
  onUpdated: () => void;
  onClose?: () => void;
}

function findActiveValue(attributes: GraphAttribute[], key: string): string {
  const match = attributes.find((a) => a.attr_key === key && a.state === 'active');
  return match && match.value !== null && match.value !== undefined ? String(match.value) : '';
}

export default function EntityAttributeEditor({
  entityId,
  attributes,
  onUpdated,
  onClose,
}: EntityAttributeEditorProps) {
  const [priority, setPriority] = useState(() => findActiveValue(attributes, 'priority'));
  const [severity, setSeverity] = useState(() => findActiveValue(attributes, 'severity'));
  const [effort, setEffort] = useState(() => findActiveValue(attributes, 'effort'));
  const [dueAt, setDueAt] = useState(() => findActiveValue(attributes, 'due_at').slice(0, 10));
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const commitAttr = async (attrKey: string, value: unknown, valueType: string) => {
    if (value === '' || value === null || value === undefined) return;
    setSavingKey(attrKey);
    setError(null);
    try {
      await setGraphEntityAttribute(entityId, {
        attr_key: attrKey,
        value,
        value_type: valueType,
      });
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not save ${attrKey}.`);
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <div className="shared-graph-editor" role="region" aria-label="Edit attributes">
      <div className="shared-graph-editor__header">
        <span className="shared-graph-editor__title">Attributes</span>
        {onClose && (
          <button type="button" className="shared-graph-btn" onClick={onClose}>
            Done
          </button>
        )}
      </div>

      {error && <p className="shared-graph-error" role="alert">{error}</p>}

      <div className="shared-graph-attr-grid">
        <div className="shared-graph-field">
          <span>Priority</span>
          <TokenizedSelect
            ariaLabel="Priority"
            className="shared-graph-select-trigger"
            value={priority}
            options={PRIORITY_OPTIONS}
            disabled={savingKey === 'priority'}
            onValueChange={(nextValue) => {
              setPriority(nextValue);
              if (nextValue) void commitAttr('priority', nextValue, 'enum');
            }}
          />
        </div>

        <div className="shared-graph-field">
          <span>Severity</span>
          <TokenizedSelect
            ariaLabel="Severity"
            className="shared-graph-select-trigger"
            value={severity}
            options={SEVERITY_OPTIONS}
            disabled={savingKey === 'severity'}
            onValueChange={(nextValue) => {
              setSeverity(nextValue);
              if (nextValue) void commitAttr('severity', nextValue, 'enum');
            }}
          />
        </div>

        <label className="shared-graph-field">
          <span>Effort (1–10)</span>
          <input
            type="number"
            min={1}
            max={10}
            step={1}
            className="shared-graph-input"
            value={effort}
            disabled={savingKey === 'effort'}
            onChange={(e) => setEffort(e.target.value)}
            onBlur={() => {
              const num = Number(effort);
              if (Number.isFinite(num) && num >= 1 && num <= 10) {
                void commitAttr('effort', num, 'number');
              }
            }}
          />
        </label>

        <label className="shared-graph-field">
          <span>Due date</span>
          <input
            type="date"
            className="shared-graph-input"
            value={dueAt}
            disabled={savingKey === 'due_at'}
            onChange={(e) => {
              setDueAt(e.target.value);
              if (e.target.value) void commitAttr('due_at', e.target.value, 'date');
            }}
          />
        </label>
      </div>
    </div>
  );
}
