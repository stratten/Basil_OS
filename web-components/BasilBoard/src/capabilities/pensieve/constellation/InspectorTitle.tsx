import { useEffect, useState } from 'react';
import InlineEditableText from '@shared/inputs/InlineEditableText';
import type { EntityDetails } from '../entityDetailsApi';
import { RecordConflictError, saveRecordField, type EditValue } from '../recordEditAdapters';
import { titleFieldOf } from '../titleField';

interface InspectorTitleProps {
  entityId: string;
  entityType: string;
  displayName: string;
  /** The loaded details of the item. The heading is plain text until they arrive and when the item's name cannot be edited. */
  details: EntityDetails | null;
  /** The name was saved, so the host reloads its details and the graph. */
  onRenamed: () => void;
  /** The save lost a revision race, so the host reloads the details. */
  onConflict: () => void;
}

/** The inspector heading. Double-click renames the item, saving to the same endpoint the Edit section and the item's own window use. */
export default function InspectorTitle({ entityId, entityType, displayName, details, onRenamed, onConflict }: InspectorTitleProps) {
  const [savedName, setSavedName] = useState<string | null>(null);

  // A name saved here shows at once, until the graph reloads and the node itself carries it.
  useEffect(() => {
    setSavedName(null);
  }, [entityId, displayName]);

  const field = titleFieldOf(details?.editable_fields);
  const record = details?.record;
  const shown = savedName ?? displayName;

  if (!field || !record || details?.entity_id !== entityId) {
    return <h3 className="constellation-inspector__name">{shown}</h3>;
  }

  const save = async (next: string) => {
    const current: Record<string, EditValue> = {};
    for (const entry of details.editable_fields ?? []) current[entry.key] = entry.value;
    try {
      await saveRecordField({ entityId, entityType, displayName, record }, field.key, next, current);
    } catch (error) {
      if (error instanceof RecordConflictError) onConflict();
      throw error;
    }
    setSavedName(next);
    onRenamed();
  };

  return (
    <InlineEditableText
      as="h3"
      className="constellation-inspector__name"
      editorClassName="constellation-inspector__name-editor"
      inputClassName="constellation-inspector__name-input"
      value={shown}
      ariaLabel="Name"
      dataAttributes={{ 'data-capability': 'edit_fields' }}
      maxLength={field.max_length ?? undefined}
      onCommit={save}
    />
  );
}
