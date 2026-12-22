import { Notification } from 'electron';
import type { ConsentNoticeSurface } from './hotkeyConsentNotice';

/** Electron's system notifications. `critical` urgency and no timeout keep the notice on screen in GNOME and KDE until the approval it points at has been answered. */
export function createElectronConsentSurface(): ConsentNoticeSurface {
  return {
    isSupported: () => Notification.isSupported(),
    show: (title, body) => {
      const notification = new Notification({ title, body, urgency: 'critical', timeoutType: 'never' });
      notification.show();
      return { close: () => notification.close() };
    },
  };
}
