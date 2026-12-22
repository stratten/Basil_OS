import { app, BrowserWindow, dialog } from 'electron';
import type { UpdatePromptUi } from './updateFlow';

function parentWindow(): BrowserWindow | undefined {
  return BrowserWindow.getFocusedWindow() ?? undefined;
}

async function ask(message: string, detail: string, accept: string, decline: string): Promise<boolean> {
  const options = {
    type: 'info' as const,
    message,
    detail,
    buttons: [accept, decline],
    defaultId: 0,
    cancelId: 1,
  };
  const parent = parentWindow();
  const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return result.response === 0;
}

async function tell(type: 'info' | 'error', message: string, detail: string): Promise<void> {
  const options = { type, message, detail, buttons: ['OK'], defaultId: 0 };
  const parent = parentWindow();
  if (parent) await dialog.showMessageBox(parent, options);
  else await dialog.showMessageBox(options);
}

/** Native message boxes for the update flow, parented to the focused window when there is one. */
export function createNativeUpdatePromptUi(): UpdatePromptUi {
  return {
    offerDownload: (version) =>
      ask(
        `Basil ${version} is available.`,
        `You have Basil ${app.getVersion()}. Download the update now? Basil installs it when you restart.`,
        'Download',
        'Not Now',
      ),
    offerRestart: (version) =>
      ask(
        `Basil ${version} is ready to install.`,
        'Restart Basil now to finish updating. If you choose Later, the update installs the next time Basil quits.',
        'Restart Now',
        'Later',
      ),
    tellUpToDate: () => tell('info', 'Basil is up to date.', `You have the latest version, ${app.getVersion()}.`),
    tellError: (message) => tell('error', 'Basil could not update.', message),
    showProgress: (percent) => {
      const value = percent === null ? -1 : Math.max(0, Math.min(1, percent / 100));
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.setProgressBar(value);
      }
    },
  };
}
