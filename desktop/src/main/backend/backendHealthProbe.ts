export const HEALTH_PROBE_TIMEOUT_MS = 4_000;
export const RESTART_WAIT_LIMIT_MS = 120_000;
export const RESTART_WAIT_STEP_MS = 2_000;

/** A probe of the backend's `/health`: true only for a 200 answer within the timeout. The route needs no token. */
export function createHealthProbe(getPort: () => string, timeoutMs = HEALTH_PROBE_TIMEOUT_MS, fetchImpl: typeof fetch = fetch): () => Promise<boolean> {
  return async () => {
    try {
      const response = await fetchImpl(`http://127.0.0.1:${getPort()}/health`, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
      return response.status === 200;
    } catch {
      return false;
    }
  };
}

export interface WaitForBackendOptions {
  limitMs?: number;
  stepMs?: number;
  shouldStop?: () => boolean;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
}

/** After a restart the new backend spends a while starting, and that silence is not a frozen backend. Resolves true when it answers, and false when the limit passes or `shouldStop` says the host is quitting. */
export async function waitUntilBackendAnswers(probe: () => Promise<boolean>, options: WaitForBackendOptions = {}): Promise<boolean> {
  const limit = options.limitMs ?? RESTART_WAIT_LIMIT_MS;
  const step = options.stepMs ?? RESTART_WAIT_STEP_MS;
  const sleep = options.sleep ?? ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const now = options.now ?? Date.now;
  const deadline = now() + limit;
  while (!options.shouldStop?.()) {
    if (await probe()) return true;
    if (now() >= deadline) return false;
    await sleep(step);
  }
  return false;
}
