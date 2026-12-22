export type StartupProgressState = 'starting' | 'ready' | 'failed';

/**
 * Port of `BackendStartupProgress`: what the backend says it is doing while it starts.
 *
 * The backend cannot answer a request until every startup step is finished, so the host cannot tell a backend that is busy migrating a large database from one that is hung by asking it. The backend writes this record to `startup_progress.txt` instead (see `backend/src/api/core/runtime/startup_progress.py`): the step it is in, when the step began, and a heartbeat it refreshes every second. The splash shows the step, and treats a record that is not being refreshed as a hung backend. Times are seconds since the epoch.
 */
export interface BackendStartupProgress {
  state: StartupProgressState;
  phase: string;
  detail: string;
  pid: number;
  startedAt: number;
  phaseStartedAt: number;
  updatedAt: number;
}

/** A backend whose heartbeat is older than this is hung, not slow. */
export const STARTUP_STALL_SECONDS = 60;
/** Clock readings of the same launch can differ by a moment, so a record that began this much before the launch still counts as the launch's. */
export const STARTUP_LAUNCH_SLACK_SECONDS = 2;

const STATES: ReadonlySet<string> = new Set(['starting', 'ready', 'failed']);

/** Parses a record, or returns null when it is not a valid one. A backend that has not written it yet is normal early in a launch, so null is not an error. */
export function parseStartupProgress(text: string): BackendStartupProgress | null {
  const fields = new Map<string, string>();
  for (const line of text.split('\n')) {
    const separator = line.indexOf('=');
    if (separator < 0) continue;
    fields.set(line.slice(0, separator), line.slice(separator + 1).replace(/\r$/, ''));
  }
  const state = fields.get('state');
  const startedAt = Number(fields.get('started_at'));
  const updatedAt = Number(fields.get('updated_at'));
  if (!state || !STATES.has(state) || !fields.has('started_at') || !fields.has('updated_at') || !Number.isFinite(startedAt) || !Number.isFinite(updatedAt)) return null;
  const phaseStartedAt = Number(fields.get('phase_started_at'));
  const pid = Number.parseInt(fields.get('pid') ?? '', 10);
  return {
    state: state as StartupProgressState,
    phase: fields.get('phase') ?? '',
    detail: fields.get('detail') ?? '',
    pid: Number.isFinite(pid) ? pid : 0,
    startedAt,
    phaseStartedAt: fields.has('phase_started_at') && Number.isFinite(phaseStartedAt) ? phaseStartedAt : startedAt,
    updatedAt,
  };
}

/** Whether the record was written by a backend started for the launch that began at `launchSeconds`, and not left over from an earlier run. */
export function progressBelongsToLaunch(progress: BackendStartupProgress, launchSeconds: number): boolean {
  return progress.startedAt >= launchSeconds - STARTUP_LAUNCH_SLACK_SECONDS;
}

export function startingMessage(progress: BackendStartupProgress): string {
  return progress.phase ? `Starting Basil. ${progress.phase}` : 'Starting Basil...';
}

export function failureReason(progress: BackendStartupProgress): string {
  const step = progress.phase ? `'${progress.phase}'` : 'startup';
  return progress.detail ? `the backend reported a failure during ${step}: ${progress.detail}` : `the backend reported a failure during ${step}`;
}

export function stalledReason(progress: BackendStartupProgress): string {
  return `the backend stopped responding during ${progress.phase ? `'${progress.phase}'` : 'startup'}`;
}

export function startFailureMessage(reason: string): string {
  return `Basil could not start its backend: ${reason}. You can close this window.`;
}

export type StartupAssessment =
  /** No record for this launch yet, or the backend is ready. */
  | { kind: 'none' }
  /** The backend is working on a step and its heartbeat is fresh. */
  | { kind: 'starting'; message: string }
  /** The backend reported a failure, or stopped reporting. */
  | { kind: 'failed'; reason: string };

/** Port of `StartupLoadingViewModel.evaluateStartupProgress`: what the splash should do with the backend's own report. */
export function assessStartupProgress(progress: BackendStartupProgress | null, launchSeconds: number, nowSeconds: number): StartupAssessment {
  if (!progress || !progressBelongsToLaunch(progress, launchSeconds)) return { kind: 'none' };
  switch (progress.state) {
    case 'ready':
      return { kind: 'none' };
    case 'failed':
      return { kind: 'failed', reason: failureReason(progress) };
    case 'starting':
      return nowSeconds - progress.updatedAt >= STARTUP_STALL_SECONDS ? { kind: 'failed', reason: stalledReason(progress) } : { kind: 'starting', message: startingMessage(progress) };
  }
}
