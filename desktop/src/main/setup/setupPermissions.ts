export type HelperForward = (method: string, params: Record<string, unknown>) => Promise<unknown>;

export const SETUP_PERMISSION_KINDS = ['microphone', 'accessibility', 'input_monitoring', 'screen_recording', 'apple_events'] as const;
export type SetupPermissionKind = (typeof SETUP_PERMISSION_KINDS)[number];
export type SetupPermissionStatus = Record<SetupPermissionKind, string>;

/** `SetupPermissionsStatusEvaluator.currentStatus`, read through the helper, which owns these grants on this host. Swift reports a missing Screen Recording grant as `denied`, because the preflight cannot tell refused from not yet asked. */
export async function readSetupPermissionStatus(forward: HelperForward): Promise<SetupPermissionStatus> {
  let reported: Record<string, unknown> = {};
  try {
    const response = (await forward('system.checkPermissions', {})) as { permissions?: Record<string, unknown> } | null;
    reported = response?.permissions ?? {};
  } catch {
    reported = {};
  }
  const read = (kind: SetupPermissionKind): string => (typeof reported[kind] === 'string' ? (reported[kind] as string) : 'unknown');
  return {
    microphone: read('microphone'),
    accessibility: read('accessibility'),
    input_monitoring: read('input_monitoring'),
    screen_recording: read('screen_recording') === 'granted' ? 'granted' : 'denied',
    apple_events: read('apple_events'),
  };
}

export function allRequiredPermissionsGranted(status: SetupPermissionStatus): boolean {
  return SETUP_PERMISSION_KINDS.every((kind) => status[kind] === 'granted');
}

export function isSetupPermissionKind(value: unknown): value is SetupPermissionKind {
  return typeof value === 'string' && (SETUP_PERMISSION_KINDS as readonly string[]).includes(value);
}

/** The script that tells the page the current grants (`setupAssistantPermissionStatus`). */
export function permissionStatusScript(status: SetupPermissionStatus): string {
  return `window.dispatchEvent(new CustomEvent('setupAssistantPermissionStatus', { detail: ${JSON.stringify({ permissions: status })} }));`;
}

/**
 * `requestPermission(payload:)`: asks the system for one grant, then reports the grants again. The microphone answer arrives with the helper's `permissions.changed`; the others are re-read a second later, as Swift does, because their prompts and panes answer asynchronously.
 */
export async function requestSetupPermission(kind: SetupPermissionKind, forward: HelperForward, redispatch: () => void, sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))): Promise<void> {
  let asked = true;
  try {
    await forward('system.requestPermission', { permission: kind });
  } catch {
    asked = false;
  }
  if (kind === 'microphone' && asked) return;
  await sleep(1000);
  redispatch();
}

/** `SystemSettingsPrivacyPane(permissionKind:)`, falling back to the general Privacy pane for anything else. */
export function openSetupSystemSettings(kind: unknown, forward: HelperForward): Promise<unknown> {
  const permission = isSetupPermissionKind(kind) ? kind : 'privacy';
  return forward('system.openPermissionSettings', { permission }).catch(() => undefined);
}
