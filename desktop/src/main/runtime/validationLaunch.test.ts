import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({}));

import type { WindowManager } from '../windows/windowManager';
import { RuntimeProfile, type ValidationSessionManifest } from './runtimeProfile';
import { namespacedKeychain, publishValidationProbe, validationMenu, type ValidationMenuDeps } from './validationLaunch';

function manifest(sessionRoot: string): ValidationSessionManifest {
  return {
    schemaVersion: 1,
    sessionID: 'alpha',
    sessionRoot,
    backendURL: new URL('http://127.0.0.1:43210'),
    fixtureManifestPath: path.join(sessionRoot, 'fixtures', 'manifest.json'),
    probePath: path.join(sessionRoot, 'probe.json'),
    credentialNamespace: 'com.stratten.basil.validation.alpha.',
    createdAt: '2026-12-17T10:00:00Z',
    mode: 'developerLocal',
  };
}

describe('validationMenu', () => {
  function build() {
    const agentTasks = { showStandaloneHistory: vi.fn(), showExistingAgentTask: vi.fn(), openDetached: vi.fn(), closeDetached: vi.fn(), detachedWindowIdFor: vi.fn(() => 'detached:1') };
    const preview = {
      openValidationStaticFixture: vi.fn(),
      submitValidationHTMLFeedback: vi.fn(),
      openValidationLocalServerFixture: vi.fn(),
      submitValidationLocalServerFeedback: vi.fn(),
      closeMostRecentValidationWindow: vi.fn(),
    };
    const windowManager = { callWhenReady: vi.fn(), applyVerb: vi.fn(), getRecord: vi.fn(() => ({ windowId: 'agentTaskResult' })) };
    const deps: ValidationMenuDeps = {
      sessionRoot: '/sessions/alpha',
      windowManager: windowManager as unknown as WindowManager,
      openSettings: vi.fn(),
      openBoard: vi.fn(),
      agentTasks: () => agentTasks,
      localWebPreview: () => preview,
      revealInFinder: vi.fn(),
    };
    const submenu = validationMenu(deps).submenu as Array<{ label?: string; type?: string; click?: () => void }>;
    const click = (label: string) => submenu.find((item) => item.label === label)!.click!();
    return { deps, agentTasks, preview, windowManager, submenu, click };
  }

  it('lists the Swift items in order', () => {
    expect(build().submenu.map((item) => item.label ?? item.type)).toEqual([
      'Open Settings',
      'separator',
      'Open Fixture Workspace',
      'Open Agent-Task Fixtures',
      'Open Multi-Run Agent-Task Fixture',
      'Close Multi-Run Agent-Task Fixture',
      'Assert Multi-Run Initial Focus',
      'Focus Multi-Run Root',
      'Focus Multi-Run Middle',
      'Focus Multi-Run Newest',
      'Open HTML Preview Fixture',
      'Submit HTML Preview Feedback Fixture',
      'Open Local Server Preview Fixture',
      'Open Local Server Preview Task Fixture',
      'Submit Local Server Preview Feedback Fixture',
      'Close Local Preview Window',
      'Open Managed History Fixture',
      'Close Managed History Fixture',
      'Restore Managed History Fixture',
      'separator',
      'Reveal Validation Session Folder',
    ]);
  });

  it('routes each item to its host', () => {
    const m = build();
    m.click('Open Settings');
    m.click('Open Fixture Workspace');
    m.click('Open Agent-Task Fixtures');
    m.click('Open Multi-Run Agent-Task Fixture');
    m.click('Close Multi-Run Agent-Task Fixture');
    m.click('Focus Multi-Run Middle');
    m.click('Open Local Server Preview Task Fixture');
    m.click('Open Managed History Fixture');
    m.click('Close Managed History Fixture');
    m.click('Close Local Preview Window');
    m.click('Reveal Validation Session Folder');
    expect(m.deps.openSettings).toHaveBeenCalled();
    expect(m.deps.openBoard).toHaveBeenCalled();
    expect(m.agentTasks.showStandaloneHistory).toHaveBeenCalled();
    expect(m.agentTasks.openDetached).toHaveBeenCalledWith('validation-run-history-root');
    expect(m.agentTasks.closeDetached).toHaveBeenCalledWith('validation-run-history-root');
    expect(m.windowManager.callWhenReady.mock.calls[0]?.[0]).toBe('detached:1');
    expect(m.windowManager.callWhenReady.mock.calls[0]?.[2][0]).toMatchObject({ runId: 'validation-run-history-follow-up-1' });
    expect(m.agentTasks.showExistingAgentTask.mock.calls).toEqual([['validation-local-preview'], ['validation-managed-history']]);
    expect(m.windowManager.applyVerb).toHaveBeenCalledWith('agentTaskResult', 'close');
    expect(m.preview.closeMostRecentValidationWindow).toHaveBeenCalled();
    expect(m.deps.revealInFinder).toHaveBeenCalledWith('/sessions/alpha');
  });
});

describe('publishValidationProbe', () => {
  it('writes the probe with sorted keys', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'basil-probe-'));
    publishValidationProbe(manifest(root), true, new Date('2026-12-17T10:00:00.900Z'), 4242);
    const text = readFileSync(path.join(root, 'probe.json'), 'utf-8');
    expect(text).toBe('{"application":"Basil Validation","backendAvailable":true,"processIdentifier":4242,"sessionID":"alpha","updatedAt":"2026-12-17T10:00:00Z"}');
  });
});

describe('namespacedKeychain', () => {
  const access = () => ({ read: vi.fn(async () => ({ value: null })), write: vi.fn(async () => undefined), delete: vi.fn(async () => undefined) });

  it('returns the real access outside validation', () => {
    const real = access();
    expect(namespacedKeychain(real as never, RuntimeProfile.normal)).toBe(real);
  });

  it('prefixes every key with the session namespace', async () => {
    const real = access();
    const wrapped = namespacedKeychain(real as never, new RuntimeProfile(manifest('/sessions/alpha')));
    await wrapped.read('com.basil.mcpTokenVault');
    await wrapped.write('com.basil.account', '{}');
    await wrapped.delete?.('com.basil.accessToken');
    expect(real.read).toHaveBeenCalledWith('com.stratten.basil.validation.alpha.com.basil.mcpTokenVault');
    expect(real.write).toHaveBeenCalledWith('com.stratten.basil.validation.alpha.com.basil.account', '{}');
    expect(real.delete).toHaveBeenCalledWith('com.stratten.basil.validation.alpha.com.basil.accessToken');
  });
});
