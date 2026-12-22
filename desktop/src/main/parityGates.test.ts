import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALLOWED_BRIDGE_HANDLERS } from '../shared/bridgeAllowlist';
import { WINDOW_MANIFEST } from '../shared/windowManifest';
import { isAllowedExternalUrl } from './bridge/bridgeRouter';
import { resolveBasilAppAssetPath } from './app/protocolHandler';
import { enumerateAllTrayIconFilenames } from './tray/trayManager';

const desktopRoot = path.resolve(__dirname, '..', '..');
const resourcesRoot = path.join(desktopRoot, 'resources');
const webAssetsRoot = path.join(resourcesRoot, 'web-assets');
const trayIconsRoot = path.join(resourcesRoot, 'tray-icons');

const hasStagedWebAssets = fs.existsSync(webAssetsRoot);
const hasStagedTrayIcons = fs.existsSync(trayIconsRoot);

describe('macOS Electron Parity Gate Automated Assertions', () => {
  it.runIf(hasStagedWebAssets)('Gate 2: all 29 staged window HTML entries exist under resources/web-assets', () => {
    for (const spec of Object.values(WINDOW_MANIFEST)) {
      const target = resolveBasilAppAssetPath(`basil-app://app/${spec.bundleDir}/${spec.entryHtml}`, webAssetsRoot);
      expect(target.ok).toBe(true);
      if (target.ok) {
        expect(fs.existsSync(target.filePath)).toBe(true);
      }
    }
  });

  it.runIf(hasStagedTrayIcons)('Gate 2b: all 27 staged tray PNG icons exist under resources/tray-icons', () => {
    const filenames = enumerateAllTrayIconFilenames();
    expect(filenames).toHaveLength(27);
    for (const filename of filenames) {
      expect(fs.existsSync(path.join(trayIconsRoot, filename))).toBe(true);
    }
  });

  it('Gate 3: all 52+ bridge names are explicitly allowlisted and unknown names are rejected', () => {
    expect(ALLOWED_BRIDGE_HANDLERS.size).toBeGreaterThanOrEqual(52);
    expect(ALLOWED_BRIDGE_HANDLERS.has('transientPopoverBridge')).toBe(true);
    expect(ALLOWED_BRIDGE_HANDLERS.has('arbitraryEvalBridge')).toBe(false);
  });

  it('Gate 9: blocks external URL schemes and path traversal on basil-app://app/', () => {
    expect(isAllowedExternalUrl('https://basil.app')).toBe(true);
    expect(isAllowedExternalUrl('http://localhost:3000')).toBe(true);
    expect(isAllowedExternalUrl('mailto:test@example.com')).toBe(true);
    expect(isAllowedExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false);

    const probeRoot = hasStagedWebAssets ? webAssetsRoot : desktopRoot;
    expect(resolveBasilAppAssetPath('basil-app://app/../../etc/passwd', probeRoot).ok).toBe(false);
    expect(
      resolveBasilAppAssetPath(
        'basil-app://evil/StartupLoadingWindowAssets/src/entries/startup-loading.html',
        probeRoot,
      ).ok,
    ).toBe(false);
  });
});
