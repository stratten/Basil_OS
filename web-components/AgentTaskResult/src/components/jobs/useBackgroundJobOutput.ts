import { useEffect, useState } from 'react';
import { getBackgroundJobOutput, type BackgroundJobOutput } from '../../services/backgroundJobsApi';

export const OUTPUT_REFRESH_MS = 2000;

export interface BackgroundJobOutputState {
  output: BackgroundJobOutput | null;
  /** True until the first answer (or failure) arrives. A refresh never sets it again. */
  loading: boolean;
  error: string | null;
}

/**
 * Loads the end of one job's log and, while the job runs, refreshes it every couple of seconds. One request is in flight at a time because the next refresh is scheduled only after the last one settles. The last good output stays on screen when a refresh fails. When the job stops running the effect runs once more, so the final lines appear.
 */
export function useBackgroundJobOutput(taskId: string, jobId: string, running: boolean): BackgroundJobOutputState {
  const [state, setState] = useState<BackgroundJobOutputState>({ output: null, loading: true, error: null });

  useEffect(() => {
    let canceled = false;
    let timer: number | undefined;

    async function load() {
      try {
        const next = await getBackgroundJobOutput(taskId, jobId);
        if (canceled) return;
        setState({ output: next, loading: false, error: null });
      } catch (failure) {
        if (canceled) return;
        const message = failure instanceof Error ? failure.message : 'The output could not be loaded.';
        setState(previous => ({ output: previous.output, loading: false, error: message }));
      }
      if (!canceled && running) timer = window.setTimeout(() => void load(), OUTPUT_REFRESH_MS);
    }

    void load();
    return () => {
      canceled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [taskId, jobId, running]);

  return state;
}
