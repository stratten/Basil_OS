import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AttributeValueControl, { type AttributeCommit, type AttributeReferenceLink } from './AttributeValueControl';
import { activeAttribute, isEditableDefinition, isEmptyValue } from './attributeValueFormat';
import { deleteGraphEntityAttribute, setGraphEntityAttribute } from './entityGraphApi';
import { fetchEntityDetails, type EntityDetails } from './entityDetailsApi';
import { useAttributeDefinitions } from './useAttributeDefinitions';
import type { AttributeDefinition, GraphAttribute } from './types';

export interface EntityAttributeEditorProps {
  entityId: string;
  attributes: GraphAttribute[];
  onUpdated: () => void;
  onClose?: () => void;
  /** The entity's type. When omitted it is read from the entity's details, so the editor still works for a caller that only has an id. */
  entityType?: string;
}

function isSet(definition: AttributeDefinition, attributes: GraphAttribute[], link: AttributeReferenceLink | null): boolean {
  if (definition.value_type === 'entity_ref') return link !== null;
  const attribute = activeAttribute(attributes, definition.key);
  return attribute !== undefined && !isEmptyValue(attribute.value);
}

/** Edits the fields defined for the entity's type. Which fields appear, and what control each gets, comes from the field definitions, so a field added in Settings shows up here without a code change. */
export default function EntityAttributeEditor({ entityId, attributes, onUpdated, onClose, entityType }: EntityAttributeEditorProps) {
  const [details, setDetails] = useState<EntityDetails | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latestDetails = useRef(0);

  const loadDetails = useCallback(() => {
    const request = ++latestDetails.current;
    void fetchEntityDetails(entityId).then((next) => {
      if (request === latestDetails.current) setDetails(next);
    });
  }, [entityId]);

  useEffect(() => {
    setDetails(null);
    loadDetails();
  }, [loadDetails]);

  const resolvedType = entityType ?? details?.entity_type ?? null;
  const { definitions, loading, error: definitionsError } = useAttributeDefinitions(resolvedType);
  const editable = useMemo(() => definitions.filter(isEditableDefinition), [definitions]);

  const linkFor = (definition: AttributeDefinition): AttributeReferenceLink | null => {
    const match = details?.reference_links?.find((item) => item.key === definition.key);
    return match ? { entity_id: match.entity_id, display_name: match.display_name } : null;
  };

  const save = async (definition: AttributeDefinition, commit: AttributeCommit) => {
    setSavingKey(definition.key);
    setError(null);
    try {
      if (commit.kind === 'clear') {
        await deleteGraphEntityAttribute(entityId, definition.key);
      } else {
        // A field that points at one record holds one link, and setting a new one does not retire the old one, so clear it first.
        if (definition.value_type === 'entity_ref' && linkFor(definition)) {
          await deleteGraphEntityAttribute(entityId, definition.key);
        }
        await setGraphEntityAttribute(entityId, { attr_key: definition.key, value: commit.value, value_type: commit.valueType });
      }
      loadDetails();
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not save ${definition.label}.`);
      loadDetails();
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

      {(error || definitionsError) && <p className="shared-graph-error" role="alert">{error ?? definitionsError}</p>}
      {loading && <p className="shared-graph-empty">Loading fields...</p>}
      {!loading && !definitionsError && resolvedType && editable.length === 0 && (
        <p className="shared-graph-empty">No fields are set up to edit here. Add or enable them in Settings.</p>
      )}

      <div className="shared-graph-attr-grid">
        {editable.map((definition) => {
          const link = linkFor(definition);
          const attribute = activeAttribute(attributes, definition.key);
          return (
            <div key={definition.id} className="shared-graph-field" data-attribute-key={definition.key}>
              <span className="shared-graph-field__head">
                <span className="shared-graph-field__label">{definition.label}</span>
                {isSet(definition, attributes, link) && (
                  <button
                    type="button"
                    className="shared-graph-field__clear"
                    aria-label={`Clear ${definition.label}`}
                    title={`Clear ${definition.label}`}
                    data-tooltip-instant=""
                    disabled={savingKey === definition.key}
                    onClick={() => void save(definition, { kind: 'clear' })}
                  >
                    Clear
                  </button>
                )}
              </span>
              <AttributeValueControl
                definition={definition}
                value={attribute?.value}
                link={link}
                disabled={savingKey === definition.key}
                onCommit={(commit) => void save(definition, commit)}
                onInvalid={setError}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
