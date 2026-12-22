/** One system notification that can be taken down again. */
export interface ConsentNotification {
  close(): void;
}

/** What the notice needs from Electron, so a test can supply a fake. */
export interface ConsentNoticeSurface {
  isSupported(): boolean;
  /** Shows a notification that stays on screen until it is closed. */
  show(title: string, body: string): ConsentNotification;
}

/** The label a person sees for a binding id, matching the name the helper registers with the desktop ("Basil: agent task"). */
function bindingLabel(bindingId: string): string {
  return `Basil: ${bindingId.replace(/_/g, ' ')}`;
}

/**
 * Points the person at the desktop's shortcut-approval dialog. On Linux the desktop owns that dialog, draws it itself, and often opens it behind Basil's windows, so Basil cannot raise it. The helper reports when it has been waiting for an answer, and this shows a notification, which the desktop draws above every window, until the answer arrives.
 */
export class HotkeyConsentNotice {
  private current: ConsentNotification | null = null;

  constructor(
    private readonly surface: ConsentNoticeSurface,
    private readonly log: (message: string) => void = () => undefined,
  ) {}

  /** The helper is waiting for the desktop's answer. A second request while one is showing replaces it. */
  handlePending(bindingIds: string[]): void {
    this.dismiss();
    if (!this.surface.isSupported()) {
      this.log('The desktop is waiting for shortcut approval, but notifications are not available to say so.');
      return;
    }
    const names = bindingIds.map(bindingLabel);
    const list = names.length > 0 ? ` (${names.join(', ')})` : '';
    this.current = this.surface.show(
      'Basil is waiting for your approval',
      `Your desktop is asking whether Basil may use its keyboard shortcuts${list}. Look for the system dialog, which can be behind Basil's windows, and approve it (on GNOME the button is Add). Basil's shortcuts, including Escape to cancel a recording, only work once you have.`,
    );
  }

  /** The desktop answered, so the notice has done its job. */
  handleResolved(): void {
    this.dismiss();
  }

  private dismiss(): void {
    this.current?.close();
    this.current = null;
  }
}
