/**
 * Closed list of agent-invocable native commands, kept in lockstep with
 * backend/src/api/services/app_control/native_commands.py (verified by automated parity test).
 */

export const SETTINGS_TABS: Readonly<Record<string, string>> = Object.freeze({
  home: 'Home',
  hotkeys: 'Hotkeys',
  profile: 'Profile',
  'memory-intelligence': 'Personal Context',
  'writing-examples': 'Writing Examples',
  'entity-types': 'Entity Types',
  models: 'Models',
  reasoning: 'Automation & Agents',
  transcription: 'Transcription',
  meetings: 'Notetaker',
  capture: 'Capture',
  connections: 'Connections',
  permissions: 'Permissions',
  'phone-control': 'Work from Anywhere',
  account: 'Account',
  appearance: 'Appearance & Format',
});

export const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;

export const NATIVE_COMMAND_VERBS = ['open_settings', 'open_task'] as const;
export type NativeCommandVerb = (typeof NATIVE_COMMAND_VERBS)[number];

export interface ValidatedNativeCommand {
  verb: NativeCommandVerb;
  params: Record<string, string>;
}

export class NativeCommandValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NativeCommandValidationError';
  }
}

export function validateNativeCommand(
  verb: string,
  params: Record<string, unknown> | undefined | null,
): ValidatedNativeCommand {
  const raw = params ?? {};
  const keys = Object.keys(raw);

  if (verb === 'open_settings') {
    const unknown = keys.filter((k) => k !== 'tab');
    if (unknown.length > 0) {
      throw new NativeCommandValidationError(`open_settings does not take ${unknown[0]}.`);
    }
    if (!Object.prototype.hasOwnProperty.call(raw, 'tab')) {
      return { verb: 'open_settings', params: {} };
    }
    const tab = raw.tab;
    if (typeof tab !== 'string' || !Object.prototype.hasOwnProperty.call(SETTINGS_TABS, tab)) {
      throw new NativeCommandValidationError('That is not a Settings tab.');
    }
    return { verb: 'open_settings', params: { tab } };
  }

  if (verb === 'open_task') {
    const unknown = keys.filter((k) => k !== 'task_id');
    if (unknown.length > 0) {
      throw new NativeCommandValidationError(`open_task does not take ${unknown[0]}.`);
    }
    const taskId = raw.task_id;
    if (typeof taskId !== 'string' || !TASK_ID_PATTERN.test(taskId)) {
      throw new NativeCommandValidationError('open_task needs the id of a task.');
    }
    return { verb: 'open_task', params: { task_id: taskId } };
  }

  if (!verb) throw new NativeCommandValidationError('The command had no verb.');
  throw new NativeCommandValidationError(`The app does not run a command named ${verb}.`);
}
