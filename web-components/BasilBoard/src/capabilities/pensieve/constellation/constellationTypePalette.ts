import type { ConstellationForm } from './constellationScene';

/**
 * Fixed per-type colors for the Pensieve. Like the processing bubble, the map is a standardized spatial surface, so these do not follow theme accents: each is an OKLCH color in a mid lightness band that stays legible on both near-white and near-black canvases, and neighbors on the hue wheel are separated by lightness. Checklist items own the yellow band; no other type uses amber or yellow, which keeps the amber needs-you ring distinct. View render rules override these colors.
 */
export const BUILTIN_ENTITY_TYPE_COLORS: Readonly<Record<string, string>> = {
  agent_task: '#4A81EB',
  checklist_item: '#D6AC00',
  todo: '#E356A2',
  meeting: '#27A74B',
  conversation: '#26B7D3',
  external_record: '#018D87',
  contact: '#E5564A',
  concept: '#E87F25',
  topic: '#9867E1',
};

/** User-defined types draw from these, keyed by a stable hash of the type key; they avoid the built-in hues where possible but cannot guarantee uniqueness once many custom types exist. */
const CUSTOM_ENTITY_TYPE_COLORS: readonly string[] = ['#EB8A99', '#62D0A4', '#A0A2EF', '#AD5B33', '#4B7F28'];

const BUILTIN_TYPE_ORDER = Object.keys(BUILTIN_ENTITY_TYPE_COLORS);

const ENTITY_TYPE_LABELS: Readonly<Record<string, string>> = {
  agent_task: 'Agent task',
  checklist_item: 'Checklist item',
  todo: 'To-Do',
  meeting: 'Meeting',
  conversation: 'Conversation',
  external_record: 'External link',
  contact: 'Contact',
  concept: 'Concept',
  topic: 'Topic',
};

function stableTypeHash(entityType: string): number {
  let hash = 2166136261;
  for (let i = 0; i < entityType.length; i += 1) {
    hash ^= entityType.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function entityTypeColor(entityType: string): string {
  return BUILTIN_ENTITY_TYPE_COLORS[entityType]
    ?? CUSTOM_ENTITY_TYPE_COLORS[stableTypeHash(entityType) % CUSTOM_ENTITY_TYPE_COLORS.length];
}

export function formatEntityTypeLabel(entityType: string): string {
  if (ENTITY_TYPE_LABELS[entityType]) return ENTITY_TYPE_LABELS[entityType];
  const clean = entityType.replace(/_/g, ' ').trim();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : entityType;
}

/** The shape that identifies a type in the map key and sidebar swatches, matching how idle nodes of that type are drawn. */
export function entityTypeKeyForm(entityType: string): ConstellationForm {
  return entityType === 'checklist_item' ? 'step' : entityType === 'todo' ? 'todo' : 'orb';
}

export interface EntityTypeLegendItem {
  entityType: string;
  label: string;
  color: string;
  form: ConstellationForm;
}

/** One key entry per entity type on screen: built-in types in a fixed order, then custom types alphabetically. */
export function buildEntityTypeLegendItems(nodes: ReadonlyArray<{ entityType: string }>): EntityTypeLegendItem[] {
  const present = new Set(nodes.map((n) => n.entityType).filter(Boolean));
  const builtins = BUILTIN_TYPE_ORDER.filter((t) => present.has(t));
  const customs = [...present].filter((t) => !BUILTIN_ENTITY_TYPE_COLORS[t]).sort();
  return [...builtins, ...customs].map((entityType) => ({
    entityType,
    label: formatEntityTypeLabel(entityType),
    color: entityTypeColor(entityType),
    form: entityTypeKeyForm(entityType),
  }));
}
