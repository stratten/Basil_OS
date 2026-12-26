import { describe, expect, it } from 'vitest';
import {
  ALLOWED_BRIDGE_HANDLERS,
  SETTINGS_BRIDGE_HANDLERS,
  WINDOW_PANEL_BRIDGE_HANDLERS,
} from './bridgeAllowlist';
import {
  compactSizeWithinWorkArea,
  computeCollapsedBounds,
  computeExpandedBounds,
  interpolateRect,
  scaledWindowExtent,
  windowScaleFor,
} from './windowCollapseGeometry';
import { WINDOW_MANIFEST, WINDOW_MANIFEST_BY_ID } from './windowManifest';
import { buildHardenedWindowOptions } from './windowOptions';
import { enumerateAllTrayIconFilenames, TrayStateMachine } from '../main/tray/trayManager';

describe('windowManifest & bridgeAllowlist (AC-4.2)', () => {
  it('registers all 31 Basil desktop window kinds with unique IDs and hardened options', () => {
    expect(WINDOW_MANIFEST).toHaveLength(31);
    expect(WINDOW_MANIFEST_BY_ID.size).toBe(31);

    for (const spec of WINDOW_MANIFEST) {
      expect(spec.allowedHandlers.length).toBeGreaterThan(0);
      for (const handler of spec.allowedHandlers) {
        expect(ALLOWED_BRIDGE_HANDLERS.has(handler)).toBe(true);
      }

      const opts = buildHardenedWindowOptions(spec, '/tmp/preload.js');
      expect(opts.webPreferences?.contextIsolation).toBe(true);
      expect(opts.webPreferences?.sandbox).toBe(true);
      expect(opts.webPreferences?.nodeIntegration).toBe(false);
      expect(opts.webPreferences?.webSecurity).toBe(true);
    }
  });

  it('publishes all 31 Settings handlers and all Window/Panel handlers in the frozen allowlist', () => {
    expect(SETTINGS_BRIDGE_HANDLERS).toHaveLength(31);
    expect(WINDOW_PANEL_BRIDGE_HANDLERS.length).toBeGreaterThanOrEqual(22);
    expect(ALLOWED_BRIDGE_HANDLERS.has('basilAppearanceSettingsBridge')).toBe(true);
    expect(ALLOWED_BRIDGE_HANDLERS.has('voiceModePanelBridge')).toBe(true);
    expect(ALLOWED_BRIDGE_HANDLERS.has('__unlistedEvilBridge')).toBe(false);
  });

  it('collapses toward the nearer horizontal edge and restores the saved frame when the compact window did not move', () => {
    const workArea = { x: 0, y: 25, width: 1440, height: 875 };
    const rightSide = { x: 960, y: 120, width: 460, height: 560 };
    const collapsed = computeCollapsedBounds(rightSide, { width: 300, height: 64 }, workArea);
    expect(collapsed).toEqual({ x: 1120, y: 120, width: 300, height: 64 });
    expect(computeExpandedBounds(rightSide, collapsed, collapsed, workArea)).toEqual(rightSide);

    const leftSide = { x: 40, y: 200, width: 700, height: 600 };
    expect(computeCollapsedBounds(leftSide, { width: 300, height: 64 }, workArea)).toEqual({
      x: 40,
      y: 200,
      width: 300,
      height: 64,
    });

    const mid = interpolateRect(rightSide, collapsed, 0.5);
    expect(mid.width).toBeGreaterThan(collapsed.width);
    expect(mid.width).toBeLessThan(rightSide.width);
  });

  it('expands a moved compact window away from the nearest screen edge so it stays fully visible', () => {
    const workArea = { x: 0, y: 25, width: 1440, height: 875 };
    const saved = { x: 100, y: 100, width: 700, height: 600 };
    const initialCompact = { x: 100, y: 100, width: 300, height: 64 };
    const movedToBottomRight = { x: 1120, y: 820, width: 300, height: 64 };
    expect(computeExpandedBounds(saved, initialCompact, movedToBottomRight, workArea)).toEqual({
      x: 720,
      y: 284,
      width: 700,
      height: 600,
    });
  });

  it('caps the compact width at 400 points scaled by text size and never past the work area', () => {
    const workArea = { x: 0, y: 0, width: 1440, height: 900 };
    expect(compactSizeWithinWorkArea({ width: 520, height: 64 }, workArea, 1)).toEqual({ width: 400, height: 64 });
    expect(compactSizeWithinWorkArea({ width: 520, height: 64 }, workArea, 1.25)).toEqual({ width: 500, height: 64 });
    expect(compactSizeWithinWorkArea({ width: 520, height: 64 }, workArea, 0.9)).toEqual({ width: 400, height: 64 });
    expect(compactSizeWithinWorkArea({ width: 520, height: 64 }, workArea, 1.2)).toEqual({ width: 500, height: 64 });
    expect(windowScaleFor(0.9)).toBe(1);
    expect(windowScaleFor(1.12)).toBe(1.1);
    expect(windowScaleFor(Number.NaN)).toBe(1);
    expect(scaledWindowExtent(68, 0.9)).toBe(68);
    expect(scaledWindowExtent(68, 1.4)).toBe(95);
  });

  it('enumerates all 27 canonical StatusBarIcon_T{N|G|R}_M{N|G|Y}_B{N|G|Y} tray states', () => {
    const names = enumerateAllTrayIconFilenames();
    expect(names).toHaveLength(27);
    expect(names).toContain('StatusBarIcon_TN_MN_BN.png');
    expect(names).toContain('StatusBarIcon_TR_MG_BG.png');
    expect(names).toContain('StatusBarIcon_TR_MY_BY.png');

    const machine = new TrayStateMachine();
    const observed: string[] = [];
    machine.onChange((_state, file) => observed.push(file));
    machine.update({ middle: 'G' });
    machine.update({ top: 'R', bottom: 'Y' });
    expect(observed).toEqual([
      'StatusBarIcon_TN_MG_BN.png',
      'StatusBarIcon_TR_MG_BY.png',
    ]);
  });
});
