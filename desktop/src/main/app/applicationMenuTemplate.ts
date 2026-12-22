import type { BaseWindow, MenuItemConstructorOptions } from 'electron';

export interface ApplicationMenuActions {
  /** Null in a validation session, which has no updater. */
  checkForUpdates: (() => void) | null;
  openWindow: (kind: string) => void;
  closeWindow: (window: BaseWindow) => void;
  /** `PlainTextPasteShortcutMonitor`, which a validation session that keeps ambient behavior off does not install. */
  plainTextPasteShortcut: boolean;
  /** Menus after Window, such as a validation session's Validation menu. */
  extraMenus?: MenuItemConstructorOptions[];
}

/** The macOS menu bar of `MainMenuBuilder`. */
function macMenuTemplate(actions: ApplicationMenuActions): MenuItemConstructorOptions[] {
  const checkForUpdates = actions.checkForUpdates;
  return [
    {
      label: 'Basil',
      submenu: [
        { role: 'about', label: 'About Basil' },
        ...(checkForUpdates ? [{ label: 'Check for Updates…', click: () => checkForUpdates() }] : []),
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'Command+,', click: () => actions.openWindow('settings') },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: 'Hide Basil' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit', label: 'Quit Basil' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        // `PlainTextPasteShortcutMonitor`: Command-Shift-V pastes plain text into fields and composers, where macOS's own binding adds Option.
        actions.plainTextPasteShortcut ? { role: 'pasteAndMatchStyle', accelerator: 'Shift+CommandOrControl+V' } : { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { label: 'Basil Home', click: () => actions.openWindow('basilBoard') },
        { type: 'separator' },
        { role: 'minimize' },
        { role: 'zoom' },
        {
          label: 'Close Window',
          accelerator: 'Command+W',
          click: (_item, window) => {
            if (window) actions.closeWindow(window);
          },
        },
        { type: 'separator' },
        { role: 'front' },
      ],
    },
    ...(actions.extraMenus ?? []),
  ];
}

/**
 * The Windows and Linux menu. Every Basil window is frameless, so this menu bar is never drawn; it exists so Ctrl+, opens Settings, Ctrl+W closes the focused window, Ctrl+Q quits, and the standard editing keys keep working, which are the keyboard routes the macOS menu bar gives and a stock GNOME desktop (no tray) otherwise lacks.
 */
function desktopMenuTemplate(actions: ApplicationMenuActions): MenuItemConstructorOptions[] {
  const checkForUpdates = actions.checkForUpdates;
  return [
    {
      label: 'Basil',
      submenu: [
        { label: 'Basil Home', click: () => actions.openWindow('basilBoard') },
        { label: 'Settings…', accelerator: 'Control+,', click: () => actions.openWindow('settings') },
        ...(checkForUpdates ? [{ label: 'Check for Updates…', click: () => checkForUpdates() }] : []),
        { type: 'separator' },
        { role: 'quit', label: 'Quit Basil', accelerator: 'Control+Q' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        actions.plainTextPasteShortcut ? { role: 'pasteAndMatchStyle', accelerator: 'Shift+CommandOrControl+V' } : { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        {
          label: 'Close Window',
          accelerator: 'Control+W',
          click: (_item, window) => {
            if (window) actions.closeWindow(window);
          },
        },
      ],
    },
    ...(actions.extraMenus ?? []),
  ];
}

/** The application menu template for a platform: the macOS menu bar, or the keyboard-route menu for Windows and Linux. */
export function applicationMenuTemplate(actions: ApplicationMenuActions, platform: NodeJS.Platform = process.platform): MenuItemConstructorOptions[] {
  return platform === 'darwin' ? macMenuTemplate(actions) : desktopMenuTemplate(actions);
}
