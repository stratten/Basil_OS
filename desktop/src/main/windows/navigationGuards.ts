import type { App, WebContents } from 'electron';
import { isAllowedExternalUrl } from '../bridge/bridgeRouter';

/** Basil pages only ever load from the bundled app scheme; a link must never replace one of them in place. */
export function isInAppNavigation(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).protocol === 'basil-app:';
  } catch {
    return false;
  }
}

/** What a page-initiated navigation or new window resolves to, mirroring the Swift hosts' navigation policy: stay in place for Basil's own pages, hand safe links to the default browser, drop everything else. */
export function resolvePageNavigation(rawUrl: string): 'allow' | 'openExternally' | 'deny' {
  if (isInAppNavigation(rawUrl)) return 'allow';
  return isAllowedExternalUrl(rawUrl) ? 'openExternally' : 'deny';
}

export function guardWebContents(contents: WebContents, openExternal: (url: string) => void): void {
  contents.setWindowOpenHandler(({ url }) => {
    if (resolvePageNavigation(url) === 'openExternally') openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    const decision = resolvePageNavigation(url);
    if (decision === 'allow') return;
    event.preventDefault();
    if (decision === 'openExternally') openExternal(url);
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

export function installNavigationGuards(app: App, openExternal: (url: string) => void): void {
  app.on('web-contents-created', (_event, contents) => guardWebContents(contents, openExternal));
}
