/** The one place that names the built-in item types for people. The map, its key and inspector, the grouped cards, the table and every filter read these, so a type is spelled the same everywhere. */
export const ENTITY_TYPE_LABELS: Readonly<Record<string, string>> = {
  agent_task: 'Agent task',
  checklist_item: 'Checklist item',
  todo: 'To-Do',
  meeting: 'Meeting',
  conversation: 'Conversation',
  contact: 'Contact',
  external_record: 'External link',
  topic: 'Topic',
  concept: 'Concept',
};

/** The name of an item type. A built-in type has a fixed name; any other type key becomes sentence-style text ("deal_stage" becomes "Deal stage"). */
export function formatEntityTypeLabel(entityType: string): string {
  if (ENTITY_TYPE_LABELS[entityType]) return ENTITY_TYPE_LABELS[entityType];
  const clean = entityType.replace(/_/g, ' ').trim();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : entityType;
}
