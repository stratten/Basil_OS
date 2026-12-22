import { describe, expect, it, vi } from 'vitest';

import { HelperHotkeySync } from './helperHotkeySync';

function harness(ignoresEnableAtStartup?: boolean) {
  const flags = { hotkeysEnabled: false };
  const configured: unknown[] = [];
  const sync = new HelperHotkeySync({
    api: {
      getJson: vi.fn(async (route: string) =>
        route === '/settings/hotkeys'
          ? { settings: { transcribe_audio: { key: 'F7', modifiers: [], enabled: true } } }
          : { settings: { enable_monitoring_at_startup: true } },
      ),
    } as never,
    trayController: { getFlags: () => flags, updateFlags: vi.fn((next: { hotkeysEnabled: boolean }) => Object.assign(flags, next)) } as never,
    trayState: { update: vi.fn() } as never,
    forwardToNativeHelper: vi.fn(async (_method: string, params: Record<string, unknown>) => {
      configured.push(params.bindings);
      return { registered: [] };
    }),
    synchronized: vi.fn(),
    ignoresEnableAtStartup,
  });
  return { sync, flags, configured };
}

describe('HelperHotkeySync startup', () => {
  it('turns hotkeys on when "Enable at startup" is set', async () => {
    const h = harness();
    await h.sync.sync();
    expect(h.flags.hotkeysEnabled).toBe(true);
    expect((h.configured[0] as unknown[]).length).toBeGreaterThan(0);
  });

  it('starts a suppressed session with hotkeys off, and the toggle still turns them on', async () => {
    const h = harness(true);
    await h.sync.sync();
    expect(h.flags.hotkeysEnabled).toBe(false);
    expect(h.configured[0]).toEqual([]);
    expect(h.sync.bindings).toHaveProperty('transcribe_audio');
    await h.sync.setEnabled(true);
    expect(h.flags.hotkeysEnabled).toBe(true);
    expect((h.configured.at(-1) as unknown[]).length).toBeGreaterThan(0);
  });
});
