import { app, Menu, nativeImage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { type ApplicationMenuActions, applicationMenuTemplate } from './applicationMenuTemplate';

/** Sets the Dock icon from the bundled image, and again once the first window shows, in case app activation replaced it. */
export function installDockIcon(trayIconsDir: string, buildIconPath: string): void {
  if (process.platform !== 'darwin' || !app.dock) return;
  const applyDockIcon = () => {
    for (const candidate of [path.join(trayIconsDir, 'DockIcon.png'), buildIconPath]) {
      if (!fs.existsSync(candidate)) continue;
      const dockImg = nativeImage.createFromPath(candidate);
      if (!dockImg.isEmpty()) {
        app.dock?.setIcon(dockImg.resize({ width: 512, height: 512, quality: 'best' }));
        return;
      }
    }
    // eslint-disable-next-line no-console
    console.warn(`[BasilDesktop] No Dock icon found in ${trayIconsDir}`);
  };
  applyDockIcon();
  app.once('browser-window-created', (_event, win) => {
    win.once('show', applyDockIcon);
  });
}

export type { ApplicationMenuActions };

/** The application menu: the macOS menu bar of `MainMenuBuilder`, or on Windows and Linux the keyboard-route menu (`applicationMenuTemplate`). */
export function installApplicationMenu(actions: ApplicationMenuActions): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenuTemplate(actions)));
}
