import { BackendHttpError, type BackendApiClient } from '../backend/backendApiClient';

export type SettingsEmit = (windowId: string, handlerName: string, event: Record<string, unknown>) => void;

/** One or more Settings sub-tabs ported from their `SettingsShellWindowController+<Panel>.swift` wiring: an init when the page reports ready, and the page's request intents answered with a snapshot and an `intentResult`. */
export interface SettingsPanelModule {
  readonly bridges: ReadonlySet<string>;
  handleReady(windowId: string, handlerName: string): Promise<void>;
  handleIntent(windowId: string, handlerName: string, body: Record<string, unknown>): Promise<void>;
  /** Backend WebSocket events the panel's view model observes. */
  handleBackendEvent?(eventType: string, json: Record<string, unknown>): void;
  /** The Settings window closed: stop observers the panel started, as the controller's `tearDown…` methods do. */
  handleSettingsClosed?(): void;
  /** A connection's browser sign-in finished and came back through `basil://mcp/...`. */
  handleConnectionCompleted?(info: Record<string, string>): void;
}

export interface SettingsPanelDeps {
  api: BackendApiClient;
  emit: SettingsEmit;
}

export type JsonRecord = Record<string, unknown>;

export function asRecord(value: unknown): JsonRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

export function optionalStr(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function optionalNum(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function bool(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** The page's `requestId`, which every request intent must carry; a blank id is malformed. */
export function requestIdOf(body: JsonRecord): string | null {
  return typeof body.requestId === 'string' && body.requestId.trim() ? body.requestId : null;
}

export function intentResult(requestId: string, succeeded: boolean, message?: string | null): JsonRecord {
  const event: JsonRecord = { type: 'intentResult', requestId, status: succeeded ? 'success' : 'error' };
  if (!succeeded && message) event.message = message;
  return event;
}

/** The backend's `detail` when it sent one, otherwise the error's own message. */
export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof BackendHttpError && error.detail) return error.detail;
  return error instanceof Error && error.message ? error.message : fallback;
}

export function httpStatusOf(error: unknown): number | null {
  return error instanceof BackendHttpError ? error.status : null;
}

/** Runs `fn`, returning its value or null when the request fails. */
export async function attempt<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

/** Logs a malformed intent the way the Swift panels' `onMalformedIntent` does in debug builds. */
export function logMalformed(tag: string, type: string): void {
  // eslint-disable-next-line no-console
  console.warn(`[BasilDesktop] [${tag}] Malformed intent: ${type}`);
}
