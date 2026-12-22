import { describe, expect, it, vi } from 'vitest';
import { HOTKEY_ROW_CATALOG, type BackendHotkeyBinding } from '../hotkeys/hotkeySync';
import type { HotkeySystemState } from '../hotkeys/hotkeyConflicts';
import { bindingToBackend, defaultBinding } from '../hotkeys/hotkeyModel';
import { resolvePageNavigation } from '../windows/navigationGuards';
import { CONTINUATION_MARKER, decideRevision, gapBeingClosed, observeSetupAgentTask, revisionAnnouncement, type AgentTaskObservation } from './setupAgentTaskObserver';
import { loginError, signupError } from './setupAccountActions';
import { permissionsWindowTitle, SetupFlow, type SetupFlowDeps, setupLaunchRoute } from './setupFlow';
import { SETUP_HOTKEY_ERRORS, SetupHotkeyWorkflow, setupHotkeyMessage } from './setupHotkeyWorkflow';
import { allRequiredPermissionsGranted, readSetupPermissionStatus, requestSetupPermission } from './setupPermissions';
import { resumeToastFrame } from './setupResumeToast';
import { closingFrame, openingPlan } from './setupTaskPane';

describe('setup agent task observation', () => {
  const partial = `Partial result.\n${CONTINUATION_MARKER}: the summary table is missing\nMore detail`;

  it('keeps revising while a follow-up runs or a continuation was just announced, then settles on the latest pass', () => {
    expect(decideRevision('completed', 'done', [{ status: 'running', resultMessage: null }], 0)).toEqual({ kind: 'revising' });
    expect(decideRevision('completed', partial, [], 30)).toEqual({ kind: 'revising' });
    expect(decideRevision('completed', partial, [], 95)).toEqual({ kind: 'settled', status: 'completed', resultMessage: partial });
    expect(decideRevision('completed', partial, [{ status: 'failed', resultMessage: 'broke' }], 10)).toEqual({ kind: 'settled', status: 'failed', resultMessage: 'broke' });
  });

  it('names the gap being closed in the announcement', () => {
    expect(gapBeingClosed(partial)).toBe('the summary table is missing');
    expect(gapBeingClosed('no marker')).toBeNull();
    expect(revisionAnnouncement(partial)).toMatch(/Gap it is working on: the summary table is missing$/);
  });

  it('polls on the staged schedule and reports one terminal outcome', async () => {
    let clock = 0;
    const waits: number[] = [];
    const responses = [{ status: 'running', result_message: 'Reading' }, { status: 'running', result_message: 'Reading' }, { status: 'failed', result_message: 'No access' }];
    const emitted: AgentTaskObservation[] = [];
    await observeSetupAgentTask('TASK-1', {
      api: { getJson: (async () => responses.shift() ?? { status: 'failed' }) as never },
      emit: (o) => emitted.push(o),
      sleep: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
      now: () => clock,
    });
    expect(waits).toEqual([2_000, 4_000, 8_000]);
    expect(emitted).toEqual([
      { agentTaskId: 'TASK-1', kind: 'progress', status: 'running', currentStep: 'Reading' },
      { agentTaskId: 'TASK-1', kind: 'terminal', status: 'failed', resultMessage: 'No access', errorMessage: 'No access' },
    ]);
  });

  it('stops quietly when canceled', async () => {
    const emitted: AgentTaskObservation[] = [];
    let canceled = false;
    await observeSetupAgentTask('TASK-2', { api: { getJson: (async () => ({ status: 'completed' })) as never }, emit: (o) => emitted.push(o), sleep: async () => { canceled = true; } }, () => canceled);
    expect(emitted).toEqual([]);
  });
});

describe('setup launch route and titles', () => {
  it('routes first runs to setup and skipped setups to a permission check', () => {
    expect(setupLaunchRoute(true, true)).toBe('nothing');
    expect(setupLaunchRoute(false, true)).toBe('permissionsCheckOnly');
    expect(setupLaunchRoute(null, false)).toBe('primarySetupFlow');
  });

  it('titles the permissions window by how it was opened', () => {
    expect(permissionsWindowTitle({ autoPresented: true, continueToSetupAssistant: false, isReturningUserCheck: true } as never)).toBe('Welcome Back');
    expect(permissionsWindowTitle({ autoPresented: true, continueToSetupAssistant: true, isReturningUserCheck: false } as never)).toBe('Basil Permissions Required');
    expect(permissionsWindowTitle({ autoPresented: false, continueToSetupAssistant: false, isReturningUserCheck: false } as never)).toBe('Basil Permissions Setup');
  });

  it('skips the first-run permission gate only when told to', async () => {
    const flowWith = (skipsFirstRunPermissionGate: boolean) => {
      const forward = vi.fn(async () => ({}));
      const flow = new SetupFlow({ forward, skipsFirstRunPermissionGate } as unknown as SetupFlowDeps);
      const presentAssistant = vi.spyOn(flow, 'presentAssistant').mockResolvedValue();
      const presentPermissions = vi.spyOn(flow, 'presentPermissions').mockReturnValue();
      return { flow, forward, presentAssistant, presentPermissions };
    };
    const fixture = flowWith(true);
    await fixture.flow.presentPrimaryFlow();
    expect(fixture.presentAssistant).toHaveBeenCalledOnce();
    expect(fixture.forward).not.toHaveBeenCalled();
    const normal = flowWith(false);
    await normal.flow.presentPrimaryFlow();
    expect(normal.forward).toHaveBeenCalled();
    expect(normal.presentPermissions).toHaveBeenCalledWith({ autoPresented: false, continueToSetupAssistant: true, isReturningUserCheck: false });
  });
});

describe('setup account validation', () => {
  it('applies the Settings, Account rules before contacting the auth service', () => {
    expect(loginError('  ', 'x')).toBe('Enter the email address for your Basil account.');
    expect(loginError('a@b.co', '')).toBe('Enter your password.');
    expect(loginError('a@b.co', 'x')).toBeNull();
    expect(signupError('a@b.co', '1234567', '1234567')).toBe('Password must be at least 8 characters.');
    expect(signupError('a@b.co', '🌿🌿🌿🌿🌿🌿🌿🌿', '🌿🌿🌿🌿🌿🌿🌿🌿')).toBeNull();
    expect(signupError('a@b.co', '12345678', '12345679')).toBe('Passwords don’t match.');
  });
});

describe('setup permissions', () => {
  it('reads a missing Screen Recording grant as denied and anything unreported as unknown', async () => {
    const status = await readSetupPermissionStatus(async () => ({ permissions: { microphone: 'granted', screen_recording: 'not_determined', accessibility: 'granted' } }));
    expect(status).toEqual({ microphone: 'granted', accessibility: 'granted', input_monitoring: 'unknown', screen_recording: 'denied', apple_events: 'unknown' });
    expect(allRequiredPermissionsGranted(status)).toBe(false);
    expect(await readSetupPermissionStatus(async () => { throw new Error('helper down'); })).toMatchObject({ microphone: 'unknown' });
  });

  it('re-reads the grants a second after asking for one that answers asynchronously', async () => {
    const calls: string[] = [];
    let redispatched = 0;
    await requestSetupPermission('accessibility', async (method) => { calls.push(method); return {}; }, () => { redispatched += 1; }, async () => undefined);
    expect(calls).toEqual(['system.requestPermission']);
    expect(redispatched).toBe(1);
  });
});

describe('setup window geometry', () => {
  const workArea = { x: 0, y: 25, width: 1800, height: 1100 };

  it('widens the window for the task pane and refuses when there is no room', () => {
    expect(openingPlan({ x: 1000, y: 100, width: 1188, height: 892 }, 988, workArea)).toEqual({ windowFrame: { x: 92, y: 100, width: 1708, height: 892 }, paneWidth: 520 });
    expect(openingPlan({ x: 0, y: 100, width: 1188, height: 892 }, 988, { ...workArea, width: 1300 })).toBeNull();
    expect(closingFrame({ x: 0, y: 100, width: 1708, height: 892 }, 520, 988)).toEqual({ x: 0, y: 100, width: 1188, height: 892 });
  });

  it('anchors the resume toast under the menu bar icon, kept inside the screen', () => {
    expect(resumeToastFrame(120, { x: 1790, y: 0, width: 24, height: 24 }, workArea)).toEqual({ x: 1456, y: 32, width: 328, height: 128 });
  });
});

describe('setup hotkey workflow', () => {
  const quiet: HotkeySystemState = { symbolicHotKeys: null, siriPreferences: null, functionKeysAreStandard: true, macOSMajorVersion: 27 };
  const store = (initial: Record<string, BackendHotkeyBinding>) => {
    const saves: Record<string, BackendHotkeyBinding>[] = [];
    return { saves, store: { load: async () => saves.at(-1) ?? initial, save: async (b: Record<string, BackendHotkeyBinding>) => { saves.push(b); } } };
  };
  const defaults = () => Object.fromEntries(HOTKEY_ROW_CATALOG.map((r) => [r.id, bindingToBackend(defaultBinding(r.id, 'darwin'))]));

  it('refuses a clash until it is acknowledged, and never saves on a check', async () => {
    const { saves, store: s } = store(defaults());
    const workflow = new SetupHotkeyWorkflow(s, HOTKEY_ROW_CATALOG, async () => quiet);
    const clash = { key: 'Space', modifiers: ['option'], isDoublePress: false, doublePressKey: null };
    const refused = await workflow.apply('home_board_toggle', clash, false, false);
    expect(refused.saved).toBe(false);
    expect((refused.payload.conflicts as unknown[]).length).toBeGreaterThan(0);
    expect((await workflow.apply('home_board_toggle', clash, true, true)).saved).toBe(true);
    expect(saves).toEqual([]);
    await workflow.apply('home_board_toggle', clash, true, false);
    expect(saves[0]?.home_board_toggle).toMatchObject({ key: 'Space', modifiers: ['option'] });
  });

  it('fixes every clash in one save, leaving rows the person already decided', async () => {
    const clashing = { ...defaults(), home_board_toggle: bindingToBackend(defaultBinding('agent_task', 'darwin')) };
    const { saves, store: s } = store(clashing);
    const workflow = new SetupHotkeyWorkflow(s, HOTKEY_ROW_CATALOG, async () => quiet);
    expect((await workflow.resolveConflicts(new Set(['home_board_toggle']))).changed).toBe(false);
    const fixed = await workflow.resolveConflicts(new Set());
    expect(fixed.changed).toBe(true);
    expect(saves).toHaveLength(1);
    expect(fixed.payload.changes).toEqual([expect.objectContaining({ id: 'home_board_toggle', reason: 'Paprika' })]);
  });

  it('uses Swift messages for invalid keys and unreadable hotkeys', async () => {
    const workflow = new SetupHotkeyWorkflow(store({}).store, HOTKEY_ROW_CATALOG, async () => quiet);
    await expect(workflow.evaluate()).rejects.toThrow(SETUP_HOTKEY_ERRORS.notLoaded);
    const loaded = new SetupHotkeyWorkflow(store(defaults()).store, HOTKEY_ROW_CATALOG, async () => quiet);
    await expect(loaded.apply('agent_task', { key: 'K', modifiers: [], isDoublePress: false, doublePressKey: null }, false, true)).rejects.toThrow(SETUP_HOTKEY_ERRORS.needsModifier);
    await expect(loaded.apply('nope', { key: 'K', modifiers: ['control'], isDoublePress: false, doublePressKey: null }, false, true)).rejects.toThrow(SETUP_HOTKEY_ERRORS.unknownHotkey);
    expect(setupHotkeyMessage(new Error('HTTP 500'))).toBe("I couldn't read or save your hotkeys just now. You can change them in Settings, Hotkeys.");
  });
});

describe('page navigation guard', () => {
  it('keeps Basil pages in place, sends safe links to the browser, and drops the rest', () => {
    expect(resolvePageNavigation('basil-app://app/SetupAssistant/index.html')).toBe('allow');
    expect(resolvePageNavigation('https://basil.example/help')).toBe('openExternally');
    expect(resolvePageNavigation('mailto:help@basil.example')).toBe('openExternally');
    expect(resolvePageNavigation('file:///etc/passwd')).toBe('deny');
    expect(resolvePageNavigation('javascript:alert(1)')).toBe('deny');
    expect(resolvePageNavigation('not a url')).toBe('deny');
  });
});
