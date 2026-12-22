import type { MenuItemConstructorOptions } from 'electron';
import type { ModelPickerItem } from '../bridge/bridgeRouter';

/** Drops a trailing "(Provider)" suffix when a name remains, as the Proactive Suggestions menu does on macOS. */
export function shortModelLabel(name: string): string {
  const trimmed = name.trim();
  if (!trimmed.endsWith(')')) return trimmed;
  const open = trimmed.lastIndexOf('(');
  if (open <= 0) return trimmed;
  const head = trimmed.slice(0, open).trim();
  return head || trimmed;
}

/** The Proactive Suggestions model menu: a disabled section header per non-empty group, a separator between groups, and a "* " mark on the selected model. */
export function modelPickerMenuTemplate(
  models: ModelPickerItem[],
  selectedModelId: string | null,
  onSelect: (modelId: string) => void,
): MenuItemConstructorOptions[] {
  const local = models.filter((model) => model.category === 'local');
  const api = models.filter((model) => model.category !== 'local');
  const template: MenuItemConstructorOptions[] = [];
  const appendSection = (title: string, items: ModelPickerItem[]) => {
    if (items.length === 0) return;
    if (template.length > 0) template.push({ type: 'separator' });
    template.push({ label: title, enabled: false });
    for (const model of items) {
      const prefix = model.id === selectedModelId ? '* ' : '  ';
      template.push({ label: `${prefix}${shortModelLabel(model.label)}`, click: () => onSelect(model.id) });
    }
  };
  appendSection('Local Models', local);
  appendSection('API Models', api);
  return template;
}

/** Content size of the Dill and Capture model popovers, matching the macOS popover. */
export function modelPickerPopoverSize(modelCount: number): { width: number; height: number } {
  return { width: 210, height: Math.min(260, Math.max(70, 34 + modelCount * 28)) };
}
