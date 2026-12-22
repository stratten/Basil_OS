import { dialog, type BrowserWindow } from 'electron';
import type { WindowManager } from './windowManager';

/** Open and save panels attached to the Basil window that asked for them, or free-standing when that window is gone. */
export function createWindowDialogs(windowManager: WindowManager) {
  /** A follow-up capture's window ID carries its host after `@`, so a panel it opens attaches to that host. */
  const parentWindowFor = (windowId: string): BrowserWindow | null => {
    const record = windowManager.getRecord(windowId) ?? windowManager.getRecord(windowId.split('@')[1] ?? '');
    return record && !record.browserWindow.isDestroyed() ? record.browserWindow : null;
  };

  const showOpen = async (windowId: string, options: Electron.OpenDialogOptions): Promise<string[] | null> => {
    const parent = parentWindowFor(windowId);
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : result.filePaths;
  };

  return {
    /** `pickPaths`: files and folders, several at once. */
    pickPaths: async (windowId: string, options: { prompt?: string; message?: string }) =>
      (await showOpen(windowId, { properties: ['openFile', 'openDirectory', 'multiSelections'], buttonLabel: options.prompt, message: options.message })) ?? [],
    /** A Markdown save panel with the suggested filename. */
    pickSavePath: async (windowId: string, filenameSuggestion: string): Promise<string | null> => {
      const parent = parentWindowFor(windowId);
      const options: Electron.SaveDialogOptions = { defaultPath: filenameSuggestion, filters: [{ name: 'Markdown', extensions: ['md'] }] };
      const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
      return result.canceled || !result.filePath ? null : result.filePath;
    },
    /** The Basil Home attach panel. */
    showBoardOpenDialog: (windowId: string, options: { title?: string; files?: boolean; directories?: boolean; multiple?: boolean }) => {
      const properties: Array<'openFile' | 'openDirectory' | 'multiSelections'> = [];
      if (options.files) properties.push('openFile');
      if (options.directories) properties.push('openDirectory');
      if (options.multiple) properties.push('multiSelections');
      return showOpen(windowId, { title: options.title, message: options.title, properties });
    },
  };
}
