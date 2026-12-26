import type { EditableField } from './entityDetailsApi';

/** The keys that hold an item's own name, in the order they are preferred. Tasks, checklist items, To-Dos, and conversations call it `title`, graph-only items `display_name`, and meetings `name`. */
const TITLE_KEYS = ['title', 'display_name', 'name'] as const;

/** The editable field that is the item's name, or null when the item's name cannot be changed here. The inspector edits it in place on its heading, so the Edit section leaves it out. */
export function titleFieldOf(fields: readonly EditableField[] | undefined): EditableField | null {
  if (!fields) return null;
  for (const key of TITLE_KEYS) {
    const field = fields.find((entry) => entry.key === key && entry.kind === 'text');
    if (field) return field;
  }
  return null;
}
