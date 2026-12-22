import { describe, expect, it, vi } from 'vitest';
import { modelPickerMenuTemplate, modelPickerPopoverSize, shortModelLabel } from './modelPickerMenu';

describe('shortModelLabel', () => {
  it('drops a trailing provider suffix', () => {
    expect(shortModelLabel('Qwen 3 4B (Local)')).toBe('Qwen 3 4B');
  });

  it('keeps names that would become empty or have no suffix', () => {
    expect(shortModelLabel('(Local)')).toBe('(Local)');
    expect(shortModelLabel('GPT-5')).toBe('GPT-5');
  });
});

describe('modelPickerMenuTemplate', () => {
  it('groups local then API models with disabled headers, a separator, and a selection mark', () => {
    const onSelect = vi.fn();
    const template = modelPickerMenuTemplate(
      [
        { id: 'gpt', label: 'GPT (OpenAI)', category: 'api' },
        { id: 'qwen', label: 'Qwen', category: 'local' },
        { id: 'custom', label: 'Mine', category: 'custom' },
      ],
      'qwen',
      onSelect,
    );
    expect(template.map((item) => item.type === 'separator' ? '---' : item.label)).toEqual([
      'Local Models',
      '* Qwen',
      '---',
      'API Models',
      '  GPT',
      '  Mine',
    ]);
    expect(template[0].enabled).toBe(false);
    expect(template[3].enabled).toBe(false);
    (template[4].click as () => void)();
    expect(onSelect).toHaveBeenCalledWith('gpt');
  });

  it('omits empty sections and their separator', () => {
    const template = modelPickerMenuTemplate([{ id: 'gpt', label: 'GPT', category: 'api' }], null, () => {});
    expect(template.map((item) => item.label)).toEqual(['API Models', '  GPT']);
  });
});

describe('modelPickerPopoverSize', () => {
  it('matches the macOS popover bounds', () => {
    expect(modelPickerPopoverSize(1)).toEqual({ width: 210, height: 70 });
    expect(modelPickerPopoverSize(5)).toEqual({ width: 210, height: 174 });
    expect(modelPickerPopoverSize(40)).toEqual({ width: 210, height: 260 });
  });
});
