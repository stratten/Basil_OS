import type { JsonRecord } from '../settingsPanelKit';
import { declaredSecretNames } from './connectionModels';

/** Port of `LocalServerCompanionRegistration` / `LocalServerRegistration`, already in the backend's snake-case wire shape. */
export interface CompanionRegistration {
  command: string;
  args: string[];
  cwd: string | null;
  env: Record<string, string>;
  secretEnv: string[];
  startWithBasil: boolean;
  fixedPort: number | null;
  probe: JsonRecord | null;
}

export interface LocalServerRegistration {
  friendlyName: string;
  description: string | null;
  command: string;
  args: string[];
  cwd: string | null;
  env: Record<string, string>;
  sourceUrl: string | null;
  secretEnv: string[];
  companion: CompanionRegistration | null;
  install: JsonRecord | null;
}

export type LocalServerIntent =
  | { kind: 'register'; requestId: string; registration: LocalServerRegistration; secretValues: Record<string, string> }
  | { kind: 'startCompanion' | 'stopCompanion' | 'refreshStatus' | 'prepare' | 'cancelPrepare'; requestId: string; connectionId: string }
  | { kind: 'setStartWithBasil'; requestId: string; connectionId: string; enabled: boolean }
  | { kind: 'saveSecrets'; requestId: string; connectionId: string; secretValues: Record<string, string> }
  | { kind: 'installRequirement'; requestId: string; connectionId: string; name: string; command: string };

export const LOCAL_SERVER_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  'requestRegisterLocalServer',
  'requestStartCompanion',
  'requestStopCompanion',
  'requestSetCompanionStartWithBasil',
  'requestSaveLocalServerSecrets',
  'requestRefreshLocalServerStatus',
  'requestPrepareLocalServer',
  'requestCancelPrepareLocalServer',
  'requestInstallLocalServerRequirement',
]);

const SIMPLE_KINDS: Record<string, 'startCompanion' | 'stopCompanion' | 'refreshStatus' | 'prepare' | 'cancelPrepare'> = {
  requestStartCompanion: 'startCompanion',
  requestStopCompanion: 'stopCompanion',
  requestRefreshLocalServerStatus: 'refreshStatus',
  requestPrepareLocalServer: 'prepare',
  requestCancelPrepareLocalServer: 'cancelPrepare',
};

function isPlainObject(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stringList(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? (value as string[]) : null;
}

function stringMap(value: unknown): Record<string, string> | null {
  if (!isPlainObject(value)) return null;
  return Object.values(value).every((item) => typeof item === 'string') ? (value as Record<string, string>) : null;
}

function nonBlank(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function companionRegistration(body: JsonRecord): CompanionRegistration | null {
  const args = stringList(body.args);
  const env = stringMap(body.env);
  const secretEnv = stringList(body.secretEnv);
  if (typeof body.command !== 'string' || !args || !env || !secretEnv || typeof body.startWithBasil !== 'boolean') return null;
  let probe: JsonRecord | null = null;
  if (body.probe !== undefined && body.probe !== null) {
    if (!isPlainObject(body.probe)) return null;
    probe = body.probe;
  }
  return { command: body.command, args, cwd: nonBlank(body.cwd), env, secretEnv, startWithBasil: body.startWithBasil, fixedPort: typeof body.fixedPort === 'number' ? Math.trunc(body.fixedPort) : null, probe };
}

export function registrationFrom(body: JsonRecord): LocalServerRegistration | null {
  const args = stringList(body.args);
  const env = stringMap(body.env);
  const secretEnv = stringList(body.secretEnv);
  if (typeof body.friendlyName !== 'string' || typeof body.command !== 'string' || !args || !env || !secretEnv) return null;
  let companion: CompanionRegistration | null = null;
  if (body.companion !== undefined && body.companion !== null) {
    if (!isPlainObject(body.companion)) return null;
    companion = companionRegistration(body.companion);
    if (!companion) return null;
  }
  let install: JsonRecord | null = null;
  if (body.install !== undefined && body.install !== null) {
    if (!isPlainObject(body.install)) return null;
    install = body.install;
  }
  return { friendlyName: body.friendlyName, description: nonBlank(body.description), command: body.command, args, cwd: nonBlank(body.cwd), env, sourceUrl: nonBlank(body.sourceUrl), secretEnv, companion, install };
}

export function parseLocalServerIntent(type: string, body: JsonRecord): LocalServerIntent | null {
  if (typeof body.requestId !== 'string') return null;
  const requestId = body.requestId;
  const connectionId = typeof body.connectionId === 'string' ? body.connectionId : null;
  if (type === 'requestRegisterLocalServer') {
    const registration = isPlainObject(body.registration) ? registrationFrom(body.registration) : null;
    const secretValues = stringMap(body.secretValues);
    return registration && secretValues ? { kind: 'register', requestId, registration, secretValues } : null;
  }
  if (!connectionId) return null;
  const simple = SIMPLE_KINDS[type];
  if (simple) return { kind: simple, requestId, connectionId };
  if (type === 'requestSetCompanionStartWithBasil') return typeof body.startWithBasil === 'boolean' ? { kind: 'setStartWithBasil', requestId, connectionId, enabled: body.startWithBasil } : null;
  if (type === 'requestSaveLocalServerSecrets') {
    const secretValues = stringMap(body.secretValues);
    return secretValues ? { kind: 'saveSecrets', requestId, connectionId, secretValues } : null;
  }
  if (type === 'requestInstallLocalServerRequirement') return typeof body.name === 'string' && typeof body.command === 'string' ? { kind: 'installRequirement', requestId, connectionId, name: body.name, command: body.command } : null;
  return null;
}

/** `LocalServerIntent.description`: names only, so a secret value never reaches a log line. */
export function describeLocalServerIntent(intent: LocalServerIntent): string {
  if (intent.kind === 'register') return `register(requestId: ${intent.requestId}, name: ${intent.registration.friendlyName}, secretNames: ${Object.keys(intent.secretValues).sort().join(',')})`;
  if (intent.kind === 'saveSecrets') return `saveSecrets(requestId: ${intent.requestId}, connectionId: ${intent.connectionId}, secretNames: ${Object.keys(intent.secretValues).sort().join(',')})`;
  return `${intent.kind}(requestId: ${intent.requestId}, connectionId: ${intent.connectionId})`;
}

const blank = (value: string) => !value.trim();

export function validateLocalServerRegistration(registration: LocalServerRegistration, secretValues: Record<string, string>): string | null {
  if (blank(registration.friendlyName)) return 'A name is required.';
  if (blank(registration.command)) return 'A command is required.';
  if (registration.companion && blank(registration.companion.command)) return 'The background program needs a command.';
  for (const name of declaredSecretNames(registration)) {
    if (blank(secretValues[name] ?? '')) return `A value for ${name} is required.`;
  }
  return null;
}

/** The backend's `RegisterLocalServerRequest`; optional fields are left out when absent, as Swift's encoder does. */
export function registrationBody(registration: LocalServerRegistration, connectionId: string): JsonRecord {
  const body: JsonRecord = { friendly_name: registration.friendlyName, command: registration.command, args: registration.args, env: registration.env, secret_env: registration.secretEnv, connection_id: connectionId };
  if (registration.description !== null) body.description = registration.description;
  if (registration.cwd !== null) body.cwd = registration.cwd;
  if (registration.sourceUrl !== null) body.source_url = registration.sourceUrl;
  if (registration.install !== null) body.install = registration.install;
  if (registration.companion) {
    const companion = registration.companion;
    const wire: JsonRecord = { command: companion.command, args: companion.args, env: companion.env, secret_env: companion.secretEnv, start_with_basil: companion.startWithBasil };
    if (companion.cwd !== null) wire.cwd = companion.cwd;
    if (companion.fixedPort !== null) wire.fixed_port = companion.fixedPort;
    if (companion.probe !== null) wire.probe = companion.probe;
    body.companion = wire;
  }
  return body;
}
