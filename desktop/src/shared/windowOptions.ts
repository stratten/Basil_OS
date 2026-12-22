import type { BrowserWindowConstructorOptions } from 'electron';
import type { WindowSpec } from './windowManifest';

/**
 * Pure builder for hardened BrowserWindow options (verified by security unit tests).
 * Guarantees contextIsolation=true, sandbox=true, nodeIntegration=false, webSecurity=true
 * across every one of the 29 window kinds.
 */
export function buildHardenedWindowOptions(
  spec: WindowSpec,
  preloadPath: string,
  platform: NodeJS.Platform = process.platform,
): BrowserWindowConstructorOptions {
  const isFloating = spec.profile === 'floatingWidget' || spec.profile === 'miniPanel';
  const base: BrowserWindowConstructorOptions = {
    title: spec.title,
    width: spec.defaultSize.width,
    height: spec.defaultSize.height,
    minWidth: spec.minSize.width,
    minHeight: spec.minSize.height,
    ...(spec.maxSize ? { maxWidth: spec.maxSize.width, maxHeight: spec.maxSize.height } : {}),
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    resizable: true,
    minimizable: spec.profile !== 'miniPanel',
    alwaysOnTop: isFloating,
    skipTaskbar: spec.skipTaskbar,
    focusable: spec.nonActivating ? false : true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: true,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false,
    },
  };
  if (platform === 'darwin' && spec.nonActivating) {
    base.type = 'panel';
  }
  return base;
}
