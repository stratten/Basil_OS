import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BridgeRouter, isAllowedExternalUrl } from '../bridge/bridgeRouter';
import { ConnectionTokenEntryCoordinator } from '../auth/connectionTokenEntry';
import { CredentialVault } from '../auth/credentialVault';
import { HostSecretResponder } from '../auth/hostSecrets';
import { HostWebSocketDispatcher } from './hostWebSocket';
import {
  NATIVE_COMMAND_VERBS,
  NativeCommandValidationError,
  SETTINGS_TABS,
  validateNativeCommand,
} from './nativeCommandVerbs';

describe('nativeCommandVerbs parity with Python native_commands.py (AC-4.3)', () => {
  it('stays in exact lockstep with backend/src/api/services/app_control/native_commands.py', () => {
    const pyPath = path.resolve(
      __dirname,
      '..',
      '..',
      '..',
      '..',
      'backend',
      'src',
      'api',
      'services',
      'app_control',
      'native_commands.py',
    );
    const source = fs.readFileSync(pyPath, 'utf-8');
    for (const tabKey of Object.keys(SETTINGS_TABS)) {
      expect(source).toContain(`"${tabKey}"`);
    }
    for (const verb of NATIVE_COMMAND_VERBS) {
      expect(source).toContain(`"${verb}": NativeVerb`);
    }
  });

  it('validates allowed commands and rejects unknown verbs, tabs, and unsafe task IDs', () => {
    expect(validateNativeCommand('open_settings', { tab: 'appearance' })).toEqual({
      verb: 'open_settings',
      params: { tab: 'appearance' },
    });
    expect(validateNativeCommand('open_task', { task_id: 'task_123-abc' })).toEqual({
      verb: 'open_task',
      params: { task_id: 'task_123-abc' },
    });
    expect(() => validateNativeCommand('open_settings', { tab: 'invalid-tab' })).toThrow(
      NativeCommandValidationError,
    );
    expect(() => validateNativeCommand('open_task', { task_id: '../evil' })).toThrow(
      NativeCommandValidationError,
    );
    expect(() => validateNativeCommand('run_shell', {})).toThrow(NativeCommandValidationError);
  });

  it('routes HostWebSocketDispatcher native_command and rejects unallowlisted BridgeRouter handlers', async () => {
    const executed: Array<{ verb: string; params: Record<string, string> }> = [];
    const posted: Array<{ routePath: string; body: Record<string, unknown> }> = [];
    let stored = JSON.stringify({ version: 2, account: { accessToken: 'jwt-token', refreshToken: 'r', hasPaymentMethod: false }, connections: { c1: { access: 'mcp-a', refresh: 'mcp-r' } }, providerKeys: { OPENAI_API_KEY: 'sk-1' } });
    const vault = new CredentialVault({
      read: async () => ({ status: 'found', value: stored }),
      write: async (_key, value) => {
        stored = value;
      },
    });
    const secrets = new HostSecretResponder(vault);
    const events: string[] = [];
    const dispatcher = new HostWebSocketDispatcher({
      getPort: () => '8000',
      getHostToken: () => 'host-secret',
      secrets,
      connectionTokens: new ConnectionTokenEntryCoordinator({} as never, secrets),
      postResult: async (routePath, body) => {
        posted.push({ routePath, body });
      },
      probeAudioActivity: async () => ({ success: true, active_meeting_apps: [], current_calendar_event: null }),
      joinableCalendarEvents: async () => ({ success: true, joinable_events: [] }),
      handleCaptureRequest: async () => {},
      canAcceptAgentTask: () => true,
      widgetState: () => ({ canAcceptAgentTask: true, isProcessing: false, hasCompletedResult: false, rootTaskId: null }),
      runNativeCommand: (command) => {
        executed.push(command);
      },
      openExternalUrl: () => {},
      onAppearanceUpdated: () => {},
      onActivityCaptureUpdated: () => {},
      onEvent: (eventType) => events.push(eventType),
    });

    const replies: Array<Record<string, unknown>> = [];
    const send = (msg: Record<string, unknown>) => replies.push(msg);
    await dispatcher.handleMessage({ event_type: 'native_command', request_id: 'r1', verb: 'open_settings', params: { tab: 'hotkeys' } }, send);
    expect(executed).toEqual([{ verb: 'open_settings', params: { tab: 'hotkeys' } }]);
    expect(posted[0]).toEqual({ routePath: '/app-control/native-command/result', body: { request_id: 'r1', success: true } });
    await dispatcher.handleMessage({ event_type: 'native_command', request_id: 'r2', verb: 'run_shell', params: {} }, send);
    expect(posted[1].body).toEqual({ request_id: 'r2', success: false, error: 'The app does not run a command named run_shell.' });

    await dispatcher.handleMessage({ event_type: 'auth_token_request', request_id: 'a1' }, send);
    expect(replies.at(-1)).toEqual({ type: 'auth_token_response', request_id: 'a1', access_token: 'jwt-token' });
    await dispatcher.handleMessage({ type: 'provider_keys_request', correlation_id: 'p1' }, send);
    expect(replies.at(-1)).toEqual({ type: 'provider_keys_snapshot', correlation_id: 'p1', status: 'ok', keys: { OPENAI_API_KEY: 'sk-1' } });
    const before = replies.length;
    await dispatcher.handleMessage({ type: 'provider_keys_request', correlation_id: 'p1' }, send);
    expect(replies.length).toBe(before);
    await dispatcher.handleMessage({ type: 'provider_key_store', correlation_id: 'p2', name: 'ANTHROPIC_API_KEY', value: 'sk-2' }, send);
    expect(replies.at(-1)).toEqual({ type: 'provider_key_result', correlation_id: 'p2', ok: true });
    expect(JSON.parse(stored).providerKeys).toEqual({ OPENAI_API_KEY: 'sk-1', ANTHROPIC_API_KEY: 'sk-2' });
    expect(JSON.parse(stored).account.accessToken).toBe('jwt-token');
    await dispatcher.handleMessage({ type: 'mcp_token_request', correlation_id: 'm1', connection_id: 'c1', include_refresh_token: true }, send);
    expect(replies.at(-1)).toEqual({ type: 'mcp_token_response', correlation_id: 'm1', connection_id: 'c1', access_token: 'mcp-a', refresh_token: 'mcp-r' });
    await dispatcher.handleMessage({ type: 'mcp_token_store', connection_id: 'c1', access_token: 'mcp-b' }, send);
    expect(JSON.parse(stored).connections.c1).toEqual({ access: 'mcp-b' });

    await dispatcher.handleMessage({ event_type: 'scheduled_agent_task_run_started' }, send);
    expect(events).toEqual(['scheduled_agent_task_run_started']);
    await dispatcher.handleMessage({ event_type: 'audio_activity_probe', request_id: 'q1', excluded_bundle_ids: [] }, send);
    expect(posted.at(-1)).toMatchObject({ routePath: '/audio-activity/probe-response', body: { request_id: 'q1', success: true, active_meeting_apps: [] } });
    await dispatcher.handleMessage({ type: 'connection_secret_request', request_id: 's1', server_url: 'http://insecure.example' }, send);
    expect(replies.at(-1)).toMatchObject({ type: 'connection_secret_result', request_id: 's1', status: 'failed' });

    const committed: Array<Record<string, unknown>> = [];
    const openedPopovers: Array<{ opener: string; kind: string }> = [];
    const router = new BridgeRouter({
      applyWindowVerb: vi.fn(() => true),
      openWindow: vi.fn(),
      forwardToNativeHelper: vi.fn(async () => ({})),
      logRendererMessage: vi.fn(),
      openExternalUrl: vi.fn(async () => {}),
      onModelPickerRequest: (opener) => openedPopovers.push({ opener, kind: 'modelPicker' }),
      commitTransientPopover: (res) => committed.push(res),
    });
    expect(
      router.handleMessage({ windowId: 'settings', handlerName: 'unknownBridge', payload: {} }),
    ).toMatchObject({ accepted: false });
    expect(
      router.handleMessage({
        windowId: 'settings',
        handlerName: 'basilAppearanceSettingsBridge',
        payload: { action: 'close' },
      }),
    ).toMatchObject({ accepted: true });
    expect(isAllowedExternalUrl('https://basil.app')).toBe(true);
    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedExternalUrl('file:///etc/passwd')).toBe(false);
    expect(
      router.handleMessage({
        windowId: 'proactiveSuggestions',
        handlerName: 'ambientSuggestionsBridge',
        payload: { type: 'showModelPicker', models: [{ id: 'm1', label: 'M1' }] },
      }),
    ).toMatchObject({ accepted: true });
    expect(openedPopovers).toEqual([{ opener: 'proactiveSuggestions', kind: 'modelPicker' }]);
    expect(
      router.handleMessage({
        windowId: 'popover',
        handlerName: 'transientPopoverBridge',
        payload: { action: 'selectModel', modelId: 'm1' },
      }),
    ).toMatchObject({ accepted: true });
    expect(committed).toEqual([{ action: 'selectModel', modelId: 'm1' }]);
  });
});
