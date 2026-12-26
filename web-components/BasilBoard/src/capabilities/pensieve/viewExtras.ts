import type { GraphViewSpec, SortableField } from './pensieveApi';

export type SortDirection = 'asc' | 'desc';

/** Choices the user makes on the toolbar that sit on top of the active view without editing it. */
export interface ViewExtras {
  sortBy: string | null;
  sortDir: SortDirection;
  /** The entity types to show, replacing the view's own list. Null follows the view. */
  entityTypes: string[] | null;
  /** Types the map draws only as context, linked from the items in view, that the user switched off in the Types menu. A type the view itself lists is never hidden by this. */
  hiddenContextTypes: string[];
}

export const EMPTY_VIEW_EXTRAS: ViewExtras = { sortBy: null, sortDir: 'desc', entityTypes: null, hiddenContextTypes: [] };

/** The spec with the user's sort laid over it. No sort returns the same object so memoized consumers do not reload. */
export function applyViewExtras(spec: GraphViewSpec, extras: ViewExtras): GraphViewSpec {
  if (!extras.sortBy) return spec;
  return { ...spec, sort_by: extras.sortBy, sort_dir: extras.sortDir };
}

/** Names should read A to Z first; dates and numbers read newest or highest first. */
export function defaultDirectionFor(field: Pick<SortableField, 'value_type'>): SortDirection {
  return field.value_type === 'text' ? 'asc' : 'desc';
}

/** What each direction means for a kind of field, so the toggle reads as words instead of an arrow. */
export function directionLabels(valueType: string): Record<SortDirection, string> {
  if (valueType === 'date') return { desc: 'Newest first', asc: 'Oldest first' };
  if (valueType === 'number') return { desc: 'Highest first', asc: 'Lowest first' };
  return { asc: 'A to Z', desc: 'Z to A' };
}
