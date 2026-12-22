import { dialog } from 'electron';
import type { BackendApiClient } from '../backend/backendApiClient';

type Emit = (windowId: string, handlerName: string, event: Record<string, unknown>) => void;

export interface ProfilePermissionsDeps {
  api: BackendApiClient;
  emit: Emit;
  forwardToNativeHelper: (method: string, params: Record<string, unknown>) => Promise<unknown>;
}

const PROFILE_BRIDGE = 'basilProfileSettingsBridge';
const PERMISSIONS_BRIDGE = 'basilPermissionsApplicationBridge';

/** `SetupPermissionsStatusSnapshot`: the five permissions Basil requires. */
export interface PermissionsSnapshot {
  microphone: string;
  accessibility: string;
  inputMonitoring: string;
  screenRecording: string;
  appleEvents: string;
}

export const PERMISSION_KINDS = ['microphone', 'accessibility', 'input_monitoring', 'screen_recording', 'apple_events'] as const;

/** Maps the helper's `system.checkPermissions` result to the Swift snapshot. A missing or failed probe reads as "unknown", never as granted. */
export function permissionsSnapshotFromHelper(result: unknown): PermissionsSnapshot {
  const permissions = (result && typeof result === 'object' ? (result as Record<string, unknown>).permissions : null) ?? {};
  const read = (key: string): string => {
    const value = (permissions as Record<string, unknown>)[key];
    return typeof value === 'string' ? value : 'unknown';
  };
  return {
    microphone: read('microphone'),
    accessibility: read('accessibility'),
    inputMonitoring: read('input_monitoring'),
    screenRecording: read('screen_recording'),
    appleEvents: read('apple_events'),
  };
}

export async function readPermissionsSnapshot(
  forward: (method: string, params: Record<string, unknown>) => Promise<unknown>,
): Promise<PermissionsSnapshot> {
  return permissionsSnapshotFromHelper(await forward('system.checkPermissions', {}).catch(() => null));
}

const PROFILE_FIELD_KEYS: ReadonlyArray<[uiKey: string, backendKey: string]> = [
  ['fullName', 'full_name'],
  ['preferredName', 'preferred_name'],
  ['email', 'email'],
  ['jobTitle', 'job_title'],
  ['companyName', 'company_name'],
  ['industry', 'industry'],
  ['formality', 'default_formality'],
  ['tone', 'default_tone'],
  ['customInstructions', 'custom_instructions'],
];

/** `FormalityLevel` and `ToneType` raw values. */
const FORMALITY_VALUES = new Set(['casual', 'professional', 'formal']);
const TONE_VALUES = new Set(['friendly', 'business', 'technical', 'warm', 'direct', 'conversational']);

/** `ReactProfileSettingsWebView.fieldsEvent`. */
export function profileFieldsFromBackend(profile: Record<string, unknown> | null): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [uiKey, backendKey] of PROFILE_FIELD_KEYS) {
    const value = profile?.[backendKey];
    fields[uiKey] = typeof value === 'string' ? value : null;
  }
  return fields;
}

/** `ReactProfileFieldsPayload` then `UserProfileCreate`: blank strings become null, and an unknown formality or tone is dropped. */
export function profileSaveBodyFromUi(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const fields = raw as Record<string, unknown>;
  const body: Record<string, unknown> = {};
  for (const [uiKey, backendKey] of PROFILE_FIELD_KEYS) {
    const value = fields[uiKey];
    let normalized = typeof value === 'string' && value.trim() !== '' ? value : null;
    if (uiKey === 'formality' && normalized !== null && !FORMALITY_VALUES.has(normalized)) normalized = null;
    if (uiKey === 'tone' && normalized !== null && !TONE_VALUES.has(normalized)) normalized = null;
    body[backendKey] = normalized;
  }
  return body;
}

export class ProfilePermissionsBridges {
  private readonly pendingPermissionRequests = new Map<string, Array<{ windowId: string; requestId: string }>>();

  constructor(private readonly deps: ProfilePermissionsDeps) {}

  handles(handlerName: string): boolean {
    return handlerName === PROFILE_BRIDGE || handlerName === PERMISSIONS_BRIDGE;
  }

  async handleReady(windowId: string, handlerName: string): Promise<void> {
    if (handlerName === PROFILE_BRIDGE) {
      try {
        const profile = await this.deps.api.getJson<Record<string, unknown>>('/user/profile');
        this.deps.emit(windowId, PROFILE_BRIDGE, { type: 'init', protocolVersion: 1, profile: profileFieldsFromBackend(profile) });
      } catch {
        this.deps.emit(windowId, PROFILE_BRIDGE, { type: 'loadError', message: 'Failed to load Profile settings.' });
      }
      return;
    }
    const snapshot = await readPermissionsSnapshot(this.deps.forwardToNativeHelper);
    this.deps.emit(windowId, PERMISSIONS_BRIDGE, { type: 'init', protocolVersion: 1, permissions: snapshot });
  }

  async handleIntent(windowId: string, handlerName: string, body: Record<string, unknown>): Promise<void> {
    const type = typeof body.type === 'string' ? body.type : '';
    const requestId = typeof body.requestId === 'string' ? body.requestId : null;
    if (!requestId) return;
    if (handlerName === PROFILE_BRIDGE) {
      await this.handleProfileIntent(windowId, type, body, requestId);
    } else {
      await this.handlePermissionsIntent(windowId, type, body, requestId);
    }
  }

  /** The helper finished a `system.requestPermission`; refresh and settle the requests that were waiting on it. */
  async onPermissionsChanged(permission: string): Promise<void> {
    const waiting = this.pendingPermissionRequests.get(permission) ?? [];
    this.pendingPermissionRequests.delete(permission);
    for (const { windowId, requestId } of waiting) {
      await this.refreshPermissions(windowId, requestId);
    }
  }

  private result(windowId: string, handlerName: string, requestId: string, status: string, message?: string): void {
    this.deps.emit(windowId, handlerName, { type: 'intentResult', requestId, status, ...(message ? { message } : {}) });
  }

  private async handleProfileIntent(windowId: string, type: string, body: Record<string, unknown>, requestId: string): Promise<void> {
    if (type === 'saveProfile') {
      const saveBody = profileSaveBodyFromUi(body.profile);
      if (!saveBody) return;
      try {
        const updated = await this.deps.api.postJson<Record<string, unknown>>('/user/profile', saveBody);
        this.result(windowId, PROFILE_BRIDGE, requestId, 'success');
        this.deps.emit(windowId, PROFILE_BRIDGE, { type: 'snapshot', profile: profileFieldsFromBackend(updated) });
      } catch {
        this.result(windowId, PROFILE_BRIDGE, requestId, 'error', 'Failed to save profile.');
      }
      return;
    }
    if (type === 'requestClearProfile') {
      const { response } = await dialog.showMessageBox({
        type: 'warning',
        message: 'Delete All Personalization Data?',
        detail: 'This permanently deletes your profile, writing samples, communication style, and contact relationships. This cannot be undone.',
        buttons: ['Cancel', 'Delete Everything'],
        defaultId: 0,
        cancelId: 0,
      });
      if (response !== 1) {
        this.result(windowId, PROFILE_BRIDGE, requestId, 'canceled');
        return;
      }
      try {
        await this.deps.api.deleteJson('/user/profile');
        this.result(windowId, PROFILE_BRIDGE, requestId, 'success');
        this.deps.emit(windowId, PROFILE_BRIDGE, { type: 'snapshot', profile: profileFieldsFromBackend(null) });
      } catch {
        this.result(windowId, PROFILE_BRIDGE, requestId, 'error', 'Failed to delete profile data.');
      }
    }
  }

  private async refreshPermissions(windowId: string, requestId: string): Promise<void> {
    const snapshot = await readPermissionsSnapshot(this.deps.forwardToNativeHelper);
    this.deps.emit(windowId, PERMISSIONS_BRIDGE, { type: 'snapshot', permissions: snapshot });
    this.result(windowId, PERMISSIONS_BRIDGE, requestId, 'success');
  }

  private async handlePermissionsIntent(windowId: string, type: string, body: Record<string, unknown>, requestId: string): Promise<void> {
    const kind = typeof body.kind === 'string' ? body.kind : '';
    switch (type) {
      case 'requestPermissionStatus':
        await this.refreshPermissions(windowId, requestId);
        return;
      case 'requestPermission': {
        if (!(PERMISSION_KINDS as readonly string[]).includes(kind)) {
          this.result(windowId, PERMISSIONS_BRIDGE, requestId, 'error', 'Unrecognized permission kind.');
          return;
        }
        const waiting = this.pendingPermissionRequests.get(kind) ?? [];
        waiting.push({ windowId, requestId });
        this.pendingPermissionRequests.set(kind, waiting);
        try {
          await this.deps.forwardToNativeHelper('system.requestPermission', { permission: kind });
        } catch (err) {
          this.pendingPermissionRequests.set(kind, (this.pendingPermissionRequests.get(kind) ?? []).filter((w) => w.requestId !== requestId));
          this.result(windowId, PERMISSIONS_BRIDGE, requestId, 'error', err instanceof Error ? err.message : 'Permission request failed.');
        }
        return;
      }
      case 'openSystemSettings':
        if (!(PERMISSION_KINDS as readonly string[]).includes(kind)) {
          this.result(windowId, PERMISSIONS_BRIDGE, requestId, 'error', 'Unrecognized permission kind.');
          return;
        }
        try {
          await this.deps.forwardToNativeHelper('system.openPermissionSettings', { permission: kind });
        } catch {
          this.result(windowId, PERMISSIONS_BRIDGE, requestId, 'error', 'Unable to open System Settings.');
          return;
        }
        await this.refreshPermissions(windowId, requestId);
        return;
      default:
        return;
    }
  }
}
