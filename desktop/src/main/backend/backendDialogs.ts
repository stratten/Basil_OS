import { BrowserWindow, dialog } from 'electron';
import type { StartFailureChoice, StartFailureDialog } from './backendStartFailurePresenter';
import type { RestartOffer, RestartOfferChoice } from './backendResponsivenessMonitor';

/** A message box is parented to the focused window when there is one. macOS only honors `signal`, which closes a box from code, for a box with a parent. */
function parentWindow(): BrowserWindow | undefined {
  const focused = BrowserWindow.getFocusedWindow();
  return focused && !focused.isDestroyed() ? focused : undefined;
}

/** The dialog that tells the person the backend did not start, why, and where the log is. Port of `BackendStartFailurePresenter.present`. */
export function createNativeStartFailureDialog(): StartFailureDialog {
  return {
    show: async ({ reason, logPath }) => {
      const choices: StartFailureChoice[] = logPath ? ['showLog', 'quit', 'dismiss'] : ['quit', 'dismiss'];
      const labels: Record<StartFailureChoice, string> = { showLog: 'Show Log', quit: 'Quit Basil', dismiss: 'Dismiss' };
      const options = {
        type: 'error' as const,
        message: 'Basil could not start its background service',
        detail: `Basil needs it for transcription, agent tasks, and your saved data, so most of the app will not work until it starts.\n\nWhat went wrong: ${reason}.${logPath ? `\n\nThe full log is at ${logPath}.` : ''}`,
        buttons: choices.map((choice) => labels[choice]),
        defaultId: 0,
        cancelId: choices.length - 1,
      };
      const parent = parentWindow();
      const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
      return choices[result.response] ?? 'dismiss';
    },
  };
}

/** The dialog that offers to restart a backend that has stopped answering. Port of `BackendResponsivenessMonitor.offerRestart`. */
export function createNativeRestartOffer(): (offer: RestartOffer, signal: AbortSignal) => Promise<RestartOfferChoice> {
  return async ({ unresponsiveSeconds, automaticRestartFollows }, signal) => {
    const automaticSentence = automaticRestartFollows ? ' If it is still not answering after a minute, Basil restarts it automatically.' : '';
    const options = {
      type: 'warning' as const,
      message: "Basil's background service isn't responding",
      detail: `It has not answered for about ${Math.round(unresponsiveSeconds)} seconds.${automaticSentence} Restarting ends whatever it is doing right now, such as a transcription or an agent task, and starts it again.`,
      buttons: ['Restart Now', 'Wait'],
      defaultId: 0,
      cancelId: 1,
    };
    const parent = parentWindow();
    const result = parent ? await dialog.showMessageBox(parent, { ...options, signal }) : await dialog.showMessageBox(options);
    return result.response === 0 && !signal.aborted ? 'restart' : 'wait';
  };
}
