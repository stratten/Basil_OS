import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { applicationMenuTemplate, type ApplicationMenuActions } from './applicationMenuTemplate';

function actions(overrides: Partial<ApplicationMenuActions> = {}): ApplicationMenuActions {
  return { checkForUpdates: null, openWindow: vi.fn(), closeWindow: vi.fn(), plainTextPasteShortcut: true, ...overrides };
}

function allItems(template: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return template.flatMap((menu) => (Array.isArray(menu.submenu) ? menu.submenu : []));
}

function item(template: MenuItemConstructorOptions[], label: string): MenuItemConstructorOptions {
  const found = allItems(template).find((candidate) => candidate.label === label);
  if (!found) throw new Error(`No menu item labeled ${label}`);
  return found;
}

describe('application menu template', () => {
  it('keeps the macOS menu bar with Command shortcuts', () => {
    const template = applicationMenuTemplate(actions(), 'darwin');
    expect(template.map((menu) => menu.label)).toEqual(['Basil', 'Edit', 'Window']);
    expect(item(template, 'Settings…').accelerator).toBe('Command+,');
    expect(item(template, 'Close Window').accelerator).toBe('Command+W');
  });

  it('gives Windows and Linux Control shortcuts for Settings, Close Window and Quit', () => {
    for (const platform of ['linux', 'win32'] as const) {
      const template = applicationMenuTemplate(actions(), platform);
      expect(item(template, 'Settings…').accelerator).toBe('Control+,');
      expect(item(template, 'Close Window').accelerator).toBe('Control+W');
      expect(item(template, 'Quit Basil').accelerator).toBe('Control+Q');
      expect(allItems(template).some((candidate) => candidate.role === 'copy')).toBe(true);
      expect(allItems(template).some((candidate) => candidate.role === 'zoom' || candidate.role === 'front' || candidate.role === 'hide')).toBe(false);
    }
  });

  it('opens Settings and Home through the window manager on Linux', () => {
    const openWindow = vi.fn();
    const template = applicationMenuTemplate(actions({ openWindow }), 'linux');
    (item(template, 'Settings…').click as () => void)();
    (item(template, 'Basil Home').click as () => void)();
    expect(openWindow.mock.calls).toEqual([['settings'], ['basilBoard']]);
  });

  it('closes the window the shortcut was pressed in', () => {
    const closeWindow = vi.fn();
    const template = applicationMenuTemplate(actions({ closeWindow }), 'linux');
    const focused = {} as never;
    (item(template, 'Close Window').click as (menuItem: unknown, window: unknown) => void)({}, focused);
    expect(closeWindow).toHaveBeenCalledWith(focused);
  });

  it('offers Check for Updates only when an updater exists', () => {
    expect(allItems(applicationMenuTemplate(actions(), 'linux')).some((candidate) => candidate.label === 'Check for Updates…')).toBe(false);
    const check = vi.fn();
    const withUpdater = applicationMenuTemplate(actions({ checkForUpdates: check }), 'linux');
    (item(withUpdater, 'Check for Updates…').click as () => void)();
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('appends extra menus after Window on every platform', () => {
    const extra: MenuItemConstructorOptions = { label: 'Validation', submenu: [] };
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const template = applicationMenuTemplate(actions({ extraMenus: [extra] }), platform);
      expect(template.at(-1)?.label).toBe('Validation');
    }
  });
});
