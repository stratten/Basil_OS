import { describe, expect, it, vi } from 'vitest';
import { SettingsBridgeHandlers, type SettingsBridgeContext } from './settingsBridgeHandlers';

function setup() {
  const api = {
    getJson: vi.fn(async () => ({ themes: [] })),
    postJson: vi.fn(async () => ({})),
    putJson: vi.fn(async () => ({})),
    deleteJson: vi.fn(async () => ({})),
  };
  const events: Array<Record<string, unknown>> = [];
  const ctx = {
    api,
    // Panels read the sign-in state when they are built, and nothing else here.
    auth: { preference: 'basil_cloud', onChange: () => () => undefined },
    callWindowGlobal: (_windowId: string, _globalPath: string, args: unknown[]) => {
      events.push(args[0] as Record<string, unknown>);
    },
  } as unknown as SettingsBridgeContext;
  const handlers = new SettingsBridgeHandlers(ctx);
  const results = () => events.filter((event) => event.type === 'intentResult');
  return { api, handlers, events, results };
}

describe('custom appearance theme requests', () => {
  it('deletes the theme the page names, then refreshes the list and reports success', async () => {
    const { api, handlers, events, results } = setup();
    await handlers.handleIntent('w', 'basilAppearanceThemesBridge', { type: 'deleteTheme', requestId: 'r1', themeId: 'theme/1 a' });
    expect(api.deleteJson).toHaveBeenCalledWith('/settings/appearance/themes/theme%2F1%20a');
    expect(events.some((event) => event.type === 'snapshot')).toBe(true);
    expect(results()).toEqual([{ type: 'intentResult', requestId: 'r1', status: 'success' }]);
  });

  it('reports an error, and deletes nothing, when the request names no theme', async () => {
    const { api, handlers, results } = setup();
    await handlers.handleIntent('w', 'basilAppearanceThemesBridge', { type: 'deleteTheme', requestId: 'r2' });
    await handlers.handleIntent('w', 'basilAppearanceThemesBridge', { type: 'deleteTheme', requestId: 'r3', themeId: '' });
    expect(api.deleteJson).not.toHaveBeenCalled();
    expect(results().map((result) => result.status)).toEqual(['error', 'error']);
  });

  it('shows the backend message when it refuses the delete', async () => {
    const { api, handlers, results } = setup();
    api.deleteJson.mockRejectedValueOnce(new Error('Theme not found'));
    await handlers.handleIntent('w', 'basilAppearanceThemesBridge', { type: 'deleteTheme', requestId: 'r4', themeId: 'gone' });
    expect(results()).toEqual([{ type: 'intentResult', requestId: 'r4', status: 'error', message: 'Theme not found' }]);
  });

  it('still saves a theme', async () => {
    const { api, handlers, results } = setup();
    await handlers.handleIntent('w', 'basilAppearanceThemesBridge', { type: 'saveTheme', requestId: 'r5', theme: { name: 'Dusk', surfaceFinish: 'flat' } });
    expect(api.postJson).toHaveBeenCalledWith('/settings/appearance/themes', expect.objectContaining({ name: 'Dusk', surface_finish: 'flat' }));
    expect(results()[0].status).toBe('success');
  });

  it('replaces the named theme with the page\'s palette, then refreshes the list', async () => {
    const { api, handlers, events, results } = setup();
    await handlers.handleIntent('w', 'basilAppearanceThemesBridge', {
      type: 'updateTheme',
      requestId: 'r6',
      themeId: 'custom-abc',
      theme: { name: 'Dusk', primaryColorRed: 0.25, surfaceFinish: 'metal' },
    });
    expect(api.putJson).toHaveBeenCalledWith('/settings/appearance/themes/custom-abc', expect.objectContaining({ name: 'Dusk', primary_color_red: 0.25, surface_finish: 'metal' }));
    expect(events.some((event) => event.type === 'snapshot')).toBe(true);
    expect(results()).toEqual([{ type: 'intentResult', requestId: 'r6', status: 'success' }]);
  });

  it('reports an error, and replaces nothing, when an update names no theme or carries no colors', async () => {
    const { api, handlers, results } = setup();
    await handlers.handleIntent('w', 'basilAppearanceThemesBridge', { type: 'updateTheme', requestId: 'r7', theme: { name: 'Dusk' } });
    await handlers.handleIntent('w', 'basilAppearanceThemesBridge', { type: 'updateTheme', requestId: 'r8', themeId: 'custom-abc' });
    expect(api.putJson).not.toHaveBeenCalled();
    expect(results().map((result) => result.status)).toEqual(['error', 'error']);
  });
});
