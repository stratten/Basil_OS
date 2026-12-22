import type { BackendApiClient } from '../backend/backendApiClient';

/** The opening words of the note the backend appends when it schedules a continuation (`apply_continuation_note` in `gap_continuation.py`). */
export const CONTINUATION_MARKER = 'Basil is continuing automatically';
export const TERMINAL_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'canceled']);
export const ANNOUNCEMENT_GRACE_SECONDS = 90;

export interface ChainItem {
  status: string;
  resultMessage: string | null;
}

export type RevisionDecision = { kind: 'revising' } | { kind: 'settled'; status: string; resultMessage: string | null };

/** Port of `SetupAgentTaskRevisionPolicy.decide`. Call only once the root task is terminal. */
export function decideRevision(rootStatus: string, rootResultMessage: string | null, chain: ChainItem[], secondsSinceRootSettled: number): RevisionDecision {
  if (chain.some((item) => !TERMINAL_STATUSES.has(item.status.toLowerCase()))) return { kind: 'revising' };
  const latestStatus = chain.at(-1)?.status ?? rootStatus;
  const latestMessage = chain.length > 0 ? chain.at(-1)?.resultMessage ?? rootResultMessage : rootResultMessage;
  if (announcesContinuation(latestMessage) && secondsSinceRootSettled < ANNOUNCEMENT_GRACE_SECONDS) return { kind: 'revising' };
  return { kind: 'settled', status: latestStatus, resultMessage: latestMessage };
}

export function announcesContinuation(resultMessage: string | null): boolean {
  return Boolean(resultMessage?.includes(CONTINUATION_MARKER));
}

/** `gapBeingClosed(in:)`: the first line after the colon that follows the backend's marker. */
export function gapBeingClosed(resultMessage: string | null): string | null {
  if (!resultMessage) return null;
  const markerAt = resultMessage.indexOf(CONTINUATION_MARKER);
  if (markerAt < 0) return null;
  const colon = resultMessage.indexOf(':', markerAt + CONTINUATION_MARKER.length);
  if (colon < 0) return null;
  const firstLine = resultMessage.slice(colon + 1).split(/\r?\n/)[0]?.trim() ?? '';
  return firstLine ? firstLine.slice(0, 300) : null;
}

export function revisionAnnouncement(rootResultMessage: string | null): string {
  let text = "Paprika's first pass came back partial and it is now revising its work on its own, so the result so far is not final. The setup conversation can wait for it or move on in the meantime.";
  const gap = gapBeingClosed(rootResultMessage);
  if (gap) text += ` Gap it is working on: ${gap}`;
  return text;
}

export interface AgentTaskObservation {
  agentTaskId: string;
  kind: 'progress' | 'terminal';
  status: string;
  currentStep?: string;
  resultMessage?: string;
  errorMessage?: string;
}

export interface SetupAgentTaskObserverDeps {
  api: Pick<BackendApiClient, 'getJson'>;
  emit(observation: AgentTaskObservation): void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const STAGED_INTERVALS_MS = [2_000, 4_000, 8_000];
const STEADY_INTERVAL_MS = 10_000;
const HARD_CEILING_MS = 600_000;
const PROGRESS_FLOOR_MS = 10_000;

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** Builds an observation, leaving out the empty text fields as Swift's `emitAgentTaskObservation` does. */
function observation(agentTaskId: string, kind: AgentTaskObservation['kind'], status: string, fields: { currentStep?: string | null; resultMessage?: string | null; errorMessage?: string | null }): AgentTaskObservation {
  const result: AgentTaskObservation = { agentTaskId, kind, status };
  if (fields.currentStep) result.currentStep = fields.currentStep;
  if (fields.resultMessage) result.resultMessage = fields.resultMessage;
  if (fields.errorMessage) result.errorMessage = fields.errorMessage;
  return result;
}

/** Port of `pollSetupAgentTask`: watches a task setup launched and tells the setup page about progress and the final outcome, so the setup agent can narrate it. */
export async function observeSetupAgentTask(agentTaskId: string, deps: SetupAgentTaskObserverDeps, isCanceled: () => boolean = () => false): Promise<void> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const startedAt = now();
  let lastStatus: string | null = null;
  let lastMessage: string | null | undefined;
  let lastProgressAt = Number.NEGATIVE_INFINITY;
  let tick = 0;
  let rootSettledAt: number | null = null;
  let announcedRevision = false;

  while (!isCanceled()) {
    await sleep(tick < STAGED_INTERVALS_MS.length ? STAGED_INTERVALS_MS[tick] : STEADY_INTERVAL_MS);
    tick += 1;
    if (isCanceled()) return;
    if (now() - startedAt > HARD_CEILING_MS) return;
    let detail: Record<string, unknown>;
    try {
      detail = (await deps.api.getJson(`/api/v1/agent-tasks/${encodeURIComponent(agentTaskId)}`)) as Record<string, unknown>;
    } catch {
      continue;
    }
    const status = text(detail.status) ?? '';
    const resultMessage = text(detail.result_message);
    if (TERMINAL_STATUSES.has(status.toLowerCase())) {
      rootSettledAt ??= now();
      const chain = (Array.isArray(detail.follow_ups) ? detail.follow_ups : []).map((item) => {
        const entry = (item ?? {}) as Record<string, unknown>;
        return { status: text(entry.status) ?? '', resultMessage: text(entry.result_message) };
      });
      const decision = decideRevision(status, resultMessage, chain, (now() - rootSettledAt) / 1000);
      if (decision.kind === 'revising') {
        if (!announcedRevision) {
          announcedRevision = true;
          deps.emit(observation(agentTaskId, 'progress', 'running', { currentStep: revisionAnnouncement(resultMessage) }));
        }
        continue;
      }
      const failed = decision.status.toLowerCase() === 'failed';
      deps.emit(observation(agentTaskId, 'terminal', decision.status, { resultMessage: decision.resultMessage, errorMessage: failed ? decision.resultMessage : null }));
      return;
    }
    if ((lastStatus !== status || lastMessage !== resultMessage) && now() - lastProgressAt >= PROGRESS_FLOOR_MS) {
      deps.emit(observation(agentTaskId, 'progress', status, { currentStep: resultMessage }));
      lastProgressAt = now();
    }
    lastStatus = status;
    lastMessage = resultMessage;
  }
}
