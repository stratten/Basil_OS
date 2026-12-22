import { describe, expect, it } from 'vitest';
import {
  BUILTIN_ENTITY_TYPE_COLORS,
  buildEntityTypeLegendItems,
  entityTypeColor,
} from '../constellationTypePalette';

function hexToRgb(hex: string): [number, number, number] {
  const value = parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function hueDegrees(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

describe('constellationTypePalette', () => {
  it('gives every built-in type a unique color', () => {
    const colors = Object.values(BUILTIN_ENTITY_TYPE_COLORS);
    expect(new Set(colors).size).toBe(colors.length);
  });

  it('keeps built-in colors legible on both near-white and near-black canvases', () => {
    for (const [type, hex] of Object.entries(BUILTIN_ENTITY_TYPE_COLORS)) {
      const lum = relativeLuminance(hex);
      const vsWhite = 1.05 / (lum + 0.05);
      const vsBlack = (lum + 0.05) / 0.05;
      expect({ type, ok: vsWhite >= 2 && vsBlack >= 4 }).toEqual({ type, ok: true });
    }
  });

  it('reserves the amber and yellow band for checklist items alone', () => {
    expect(hueDegrees(BUILTIN_ENTITY_TYPE_COLORS.checklist_item)).toBeGreaterThanOrEqual(36);
    expect(hueDegrees(BUILTIN_ENTITY_TYPE_COLORS.checklist_item)).toBeLessThanOrEqual(62);
    for (const [type, hex] of Object.entries(BUILTIN_ENTITY_TYPE_COLORS)) {
      if (type === 'checklist_item') continue;
      const hue = hueDegrees(hex);
      expect({ type, inAmberBand: hue >= 36 && hue <= 62 }).toEqual({ type, inAmberBand: false });
    }
  });

  it('assigns stable fallback colors to custom types', () => {
    expect(entityTypeColor('client')).toBe(entityTypeColor('client'));
    expect(entityTypeColor('client')).toMatch(/^#[0-9A-F]{6}$/);
    expect(entityTypeColor('agent_task')).toBe(BUILTIN_ENTITY_TYPE_COLORS.agent_task);
  });

  it('builds one key entry per type on screen, built-ins first, with the matching shape', () => {
    const items = buildEntityTypeLegendItems([
      { entityType: 'project' },
      { entityType: 'todo' },
      { entityType: 'agent_task' },
      { entityType: 'checklist_item' },
      { entityType: 'agent_task' },
    ]);
    expect(items.map((i) => [i.entityType, i.form])).toEqual([
      ['agent_task', 'orb'],
      ['checklist_item', 'step'],
      ['todo', 'todo'],
      ['project', 'orb'],
    ]);
    expect(items.map((i) => i.label)).toEqual(['Agent task', 'Checklist item', 'To-Do', 'Project']);
  });
});
