import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnchoredPopoverModal } from '../popover/AnchoredPopoverModal';
import EntityAttributeEditor from './EntityAttributeEditor';
import RecordTriggerChip from './RecordTriggerChip';
import { activeAttribute, isEditableDefinition, isEmptyValue } from './attributeValueFormat';
import { fetchRecordGraphContext } from './entityGraphApi';
import { useAttributeDefinitions } from './useAttributeDefinitions';
import type { AttributeDefinition, GraphAttribute, GraphEdge, RecordGraphContext } from './types';

export interface RecordAttributesChipProps {
  entityType: 'agent_task' | 'todo' | 'meeting' | 'conversation' | 'contact' | 'checklist_item';
  sourceRecordId: string | null | undefined;
  /** Bump to reload the record's fields after something outside the chip changed them. */
  refreshToken?: number;
  disabled?: boolean;
  title?: string;
}

/** How many of the type's editable fields the record has a value for. A link field counts when the record has an active link under that field's key. */
export function countSetFields(
  definitions: AttributeDefinition[],
  attributes: GraphAttribute[],
  edges: GraphEdge[],
  entityId: string,
): number {
  return definitions.filter(isEditableDefinition).filter((definition) => {
    if (definition.value_type === 'entity_ref') {
      return edges.some((edge) => (
        edge.edge_type === 'belongs_to'
        && edge.state === 'active'
        && edge.from_entity_id === entityId
        && edge.role === definition.key
      ));
    }
    const attribute = activeAttribute(attributes, definition.key);
    return attribute !== undefined && !isEmptyValue(attribute.value);
  }).length;
}

/** The icon-and-count chip that opens the record's fields in a popover, beside the linked-work chip in a record header. */
export default function RecordAttributesChip({
  entityType,
  sourceRecordId,
  refreshToken = 0,
  disabled = false,
  title = 'Fields',
}: RecordAttributesChipProps) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const latestRequest = useRef(0);
  const [open, setOpen] = useState(false);
  const [context, setContext] = useState<RecordGraphContext | null>(null);
  const { definitions } = useAttributeDefinitions(sourceRecordId ? entityType : null);

  const load = useCallback(async () => {
    const request = ++latestRequest.current;
    if (!sourceRecordId) {
      setContext(null);
      return;
    }
    try {
      const next = await fetchRecordGraphContext(entityType, sourceRecordId);
      if (request === latestRequest.current) setContext(next);
    } catch {
      // Keep the previous values quietly if the graph endpoint is temporarily unreachable.
    }
  }, [entityType, sourceRecordId]);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  const entityId = context?.entity?.id ?? null;
  const attributes = context?.neighborhood?.attributes ?? [];
  const edges = context?.neighborhood?.edges ?? [];
  const setCount = useMemo(
    () => (entityId ? countSetFields(definitions, attributes, edges, entityId) : 0),
    [definitions, attributes, edges, entityId],
  );

  if (!sourceRecordId) return null;

  const label = setCount > 0 ? `${title} (${setCount} set)` : title;

  return (
    <>
      <RecordTriggerChip
        ref={anchorRef}
        icon={(
          <svg
            width="13"
            height="13"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M2 4h12M2 8h12M2 12h12" />
            <circle cx="5" cy="4" r="1.4" fill="var(--background-primary)" />
            <circle cx="10.5" cy="8" r="1.4" fill="var(--background-primary)" />
            <circle cx="6.5" cy="12" r="1.4" fill="var(--background-primary)" />
          </svg>
        )}
        count={setCount}
        label={label}
        expanded={open}
        disabled={disabled || !entityId}
        onClick={() => setOpen((current) => !current)}
      />
      <AnchoredPopoverModal
        isOpen={open && entityId !== null}
        anchorRef={anchorRef}
        title={title}
        subtitle="Values you set here are searchable and filterable."
        onClose={() => setOpen(false)}
        width={380}
        preferredPlacement="below"
      >
        {entityId && (
          <EntityAttributeEditor
            entityId={entityId}
            entityType={context?.entity?.entity_type ?? entityType}
            attributes={attributes}
            onUpdated={() => void load()}
            onClose={() => setOpen(false)}
          />
        )}
      </AnchoredPopoverModal>
    </>
  );
}
