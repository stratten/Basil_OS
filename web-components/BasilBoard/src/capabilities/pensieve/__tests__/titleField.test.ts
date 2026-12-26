import { describe, expect, it } from 'vitest';
import type { EditableField } from '../entityDetailsApi';
import { titleFieldOf } from '../titleField';

const field = (key: string, kind: EditableField['kind'] = 'text'): EditableField => ({ key, label: key, kind, value: '', max_length: null, options: null });

describe('titleFieldOf', () => {
  it('finds the name under whichever key the record type uses', () => {
    expect(titleFieldOf([field('detail', 'multiline'), field('title')])?.key).toBe('title');
    expect(titleFieldOf([field('summary', 'multiline'), field('display_name')])?.key).toBe('display_name');
    expect(titleFieldOf([field('purpose', 'multiline'), field('name')])?.key).toBe('name');
  });

  it('prefers title over display_name over name', () => {
    expect(titleFieldOf([field('name'), field('display_name'), field('title')])?.key).toBe('title');
    expect(titleFieldOf([field('name'), field('display_name')])?.key).toBe('display_name');
  });

  it('ignores a field with a matching key that is not single-line text', () => {
    expect(titleFieldOf([field('title', 'multiline')])).toBeNull();
  });

  it('is null when the item has no editable name, or no editable fields at all', () => {
    expect(titleFieldOf([field('status', 'select')])).toBeNull();
    expect(titleFieldOf([])).toBeNull();
    expect(titleFieldOf(undefined)).toBeNull();
  });
});
