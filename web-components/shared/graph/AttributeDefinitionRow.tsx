import { useState } from 'react';
import { Switch } from '../inputs/Switch';
import '../inputs/switch.css';
import { TrashIcon } from '../icons/TrashIcon';
import { deleteAttributeDefinition, fetchAttributeDefinitionUsage, updateAttributeDefinition } from './entityGraphApi';
import type { AttributeDefinition } from './types';
import './attribute-definition-row.css';

export interface AttributeDefinitionRowProps {
  definition: AttributeDefinition;
  busy: boolean;
  /** Called after a change or delete has been saved, so the list is reloaded. */
  onChanged: (notice: string) => void;
  onError: (message: string) => void;
}

/** What the confirmation says a delete leaves behind. The definition goes, and values already stored under its key stay in the database but nothing edits or filters them any more. */
export function deleteConfirmation(definition: AttributeDefinition, entityCount: number): string {
  if (entityCount === 0) return `Delete the field "${definition.label}"? No records use it.`;
  const records = entityCount === 1 ? '1 record uses' : `${entityCount} records use`;
  return `Delete the field "${definition.label}"? ${records} it. Their values stay stored but can no longer be edited or filtered.`;
}

/** Only the fields Basil seeds itself are protected. An older backend does not say, so it falls back to the built-in flag. */
export function isProtectedDefinition(definition: AttributeDefinition): boolean {
  return definition.is_protected ?? definition.is_builtin;
}

export default function AttributeDefinitionRow({ definition, busy, onChanged, onError }: AttributeDefinitionRowProps) {
  const [saving, setSaving] = useState(false);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const protectedField = isProtectedDefinition(definition);
  const disabled = busy || saving;

  const run = async (action: () => Promise<unknown>, notice: string) => {
    setSaving(true);
    try {
      await action();
      onChanged(notice);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not change the field.');
    } finally {
      setSaving(false);
    }
  };

  const askToDelete = async () => {
    setSaving(true);
    try {
      const usage = await fetchAttributeDefinitionUsage(definition.id);
      setConfirmation(deleteConfirmation(definition, usage.entity_count));
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not check where the field is used.');
    } finally {
      setSaving(false);
    }
  };

  const hasMeta = (definition.enum_values?.length ?? 0) > 0 || Boolean(definition.description);

  return (
    <div className="entity-schema-manager__attr-row attribute-definition-row" data-attribute-key={definition.key}>
      <div className="entity-schema-manager__attr-main">
        <div className="entity-schema-manager__attr-title">
          <span>{definition.label}</span>
          <span className="entity-schema-manager__mono-key">{definition.key}</span>
          <span className="entity-schema-manager__badge">{definition.value_type}</span>
          {definition.entity_type === null && <span className="entity-schema-manager__badge">All types</span>}
          {protectedField && <span className="entity-schema-manager__badge">Built-in</span>}
        </div>
        {hasMeta && (
          <span className="entity-schema-manager__attr-meta">
            {(definition.enum_values?.length ?? 0) > 0 ? `Choices: ${definition.enum_values!.join(', ')}` : ''}
            {(definition.enum_values?.length ?? 0) > 0 && definition.description ? ' · ' : ''}
            {definition.description}
          </span>
        )}
      </div>

      <div className="attribute-definition-row__controls">
        <Switch
          checked={definition.ui_editable !== false}
          label="Editable in sidebars"
          ariaLabel={`${definition.label}: editable in sidebars`}
          disabled={disabled}
          onChange={(checked) => void run(() => updateAttributeDefinition(definition.id, { ui_editable: checked }), `${definition.label} is ${checked ? 'now' : 'no longer'} editable in sidebars.`)}
        />
        <Switch
          checked={definition.ui_filterable !== false}
          label="Available as a filter"
          ariaLabel={`${definition.label}: available as a filter`}
          disabled={disabled}
          onChange={(checked) => void run(() => updateAttributeDefinition(definition.id, { ui_filterable: checked }), `${definition.label} is ${checked ? 'now' : 'no longer'} available as a filter.`)}
        />
      </div>

      <div className="attribute-definition-row__delete-slot">
        {!protectedField && confirmation === null && (
          <button
            type="button"
            className="attribute-definition-row__delete"
            aria-label={`Delete ${definition.label}`}
            title={`Delete the field "${definition.label}"`}
            disabled={disabled}
            onClick={() => void askToDelete()}
          >
            <TrashIcon />
          </button>
        )}
      </div>

      {confirmation !== null && (
        <div className="attribute-definition-row__confirm" role="alertdialog" aria-label={`Delete ${definition.label}`}>
          <span>{confirmation}</span>
          <span className="attribute-definition-row__confirm-actions">
            <button
              type="button"
              className="entity-schema-manager__btn entity-schema-manager__btn--danger entity-schema-manager__btn--compact"
              disabled={disabled}
              onClick={() => void run(() => deleteAttributeDefinition(definition.id), `Removed field "${definition.label}".`)}
            >
              Delete field
            </button>
            <button type="button" className="entity-schema-manager__btn entity-schema-manager__btn--compact" disabled={disabled} onClick={() => setConfirmation(null)}>
              Cancel
            </button>
          </span>
        </div>
      )}
    </div>
  );
}
