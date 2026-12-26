import { describe, expect, it } from 'vitest';
import { formatEntityTypeLabel as paletteLabel } from '../constellation/constellationTypePalette';
import { formatEntityType, formatGroupLabel } from '../pensieveFormat';
import { ENTITY_TYPE_LABELS, formatEntityTypeLabel } from '../pensieveEntityTypeLabels';

describe('the shared entity type labels', () => {
  it('spells every built-in type the same way in every surface', () => {
    for (const [key, label] of Object.entries(ENTITY_TYPE_LABELS)) {
      expect(formatEntityTypeLabel(key)).toBe(label);
      expect(formatEntityType(key)).toBe(label);
      expect(paletteLabel(key)).toBe(label);
    }
    expect(formatEntityTypeLabel('todo')).toBe('To-Do');
  });

  it('turns a custom type key into sentence-style text', () => {
    expect(formatEntityTypeLabel('deal_stage')).toBe('Deal stage');
    expect(formatEntityType('deal_stage')).toBe('Deal stage');
  });

  it('survives an empty or blank key', () => {
    expect(formatEntityTypeLabel('')).toBe('');
    expect(formatEntityTypeLabel('  ')).toBe('  ');
  });

  it('pluralizes a built-in type for a group header', () => {
    expect(formatGroupLabel('todo', 'x')).toBe('To-Dos');
    expect(formatGroupLabel('agent_task', 'x')).toBe('Agent tasks');
  });
});
