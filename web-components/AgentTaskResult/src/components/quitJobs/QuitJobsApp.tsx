import { useCallback, useEffect, useRef, useState } from 'react';
import { setBaseUrl } from '../../services/api';
import { useNow } from '../jobs/useNow';
import { getRunningBackgroundJobs, postQuitDecision } from './quitJobsApi';
import { postToQuitJobsHost, registerQuitJobsInitHandler } from './quitJobsBridge';
import { isRunning, type QuitJob } from './quitJobsMerge';
import QuitJobRow from './QuitJobRow';
import QuitWindowFrame from './QuitWindowFrame';
import { useLiveQuitJobs } from './useLiveQuitJobs';

type Phase = 'waiting' | 'loading' | 'ready' | 'load-failed';

const DEFAULT_KEPT_HOURS = 72;

function describeFailure(failure: unknown): string {
  return failure instanceof Error && failure.message ? failure.message : 'Basil could not reach its background service.';
}

function headline(runningCount: number): string {
  if (runningCount === 0) return 'Every background job has finished';
  return runningCount === 1 ? 'A background job is still running' : `${runningCount} background jobs are still running`;
}

/**
 * Shown when the person quits while background jobs are still running. Every running job starts checked, meaning "stop it on quit", which is what quitting did before this window existed. Unchecking a job keeps it running without Basil, for up to the kept-job limit in all, and it shows up again in its task when Basil reopens. The rows are live, like the tray in a task window: each job's latest output and clock keep moving, and a job that ends keeps its row and says how it ended. If the backend cannot be reached the window says so and offers to quit and stop everything, so a broken service never traps the person in the app.
 */
export default function QuitJobsApp() {
  const [phase, setPhase] = useState<Phase>('waiting');
  const [jobs, setJobs] = useState<QuitJob[]>([]);
  const [keptHours, setKeptHours] = useState(DEFAULT_KEPT_HOURS);
  // The jobs the person chose to keep. Nothing is kept until they say so, and a job that starts while the window is open is stopped like the rest.
  const [keptIds, setKeptIds] = useState<ReadonlySet<string>>(new Set());
  const [wsUrl, setWsUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  const running = jobs.filter(isRunning);
  const keepIds = running.filter(job => keptIds.has(job.job_id)).map(job => job.job_id);
  const now = useNow(running.length > 0);
  const connection = useLiveQuitJobs(wsUrl, phase === 'ready', setJobs);

  const load = useCallback(async () => {
    setPhase('loading');
    setError(null);
    try {
      const response = await getRunningBackgroundJobs();
      if (response.jobs.length === 0) {
        postToQuitJobsHost({ type: 'quitJobsResolved' });
        return;
      }
      setJobs(response.jobs);
      setKeptHours(Math.max(1, Math.round(response.kept_max_runtime_seconds / 3600)));
      setKeptIds(new Set());
      setPhase('ready');
    } catch (failure) {
      setError(describeFailure(failure));
      setPhase('load-failed');
    }
  }, []);

  useEffect(() => registerQuitJobsInitHandler(config => {
    if (started.current) return;
    started.current = true;
    if (config.port) setBaseUrl(config.port);
    setWsUrl(config.wsUrl ?? null);
    postToQuitJobsHost({ type: 'quitJobsReady' });
    void load();
  }), [load]);

  const cancel = useCallback(() => postToQuitJobsHost({ type: 'quitJobsCanceled' }), []);
  const quitStoppingAll = () => postToQuitJobsHost({ type: 'quitJobsResolved' });

  // Escape backs out, as it does in every Basil window that asks a question. While the answer is being saved the window cannot be dismissed.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) cancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cancel, submitting]);

  function toggle(jobId: string) {
    setKeptIds(previous => {
      const next = new Set(previous);
      if (next.has(jobId)) next.delete(jobId);
      else next.add(jobId);
      return next;
    });
  }

  async function quit() {
    setSubmitting(true);
    setError(null);
    try {
      await postQuitDecision(keepIds);
      postToQuitJobsHost({ type: 'quitJobsResolved' });
    } catch (failure) {
      setError(describeFailure(failure));
      setSubmitting(false);
    }
  }

  if (phase === 'waiting' || phase === 'loading') {
    return (
      <QuitWindowFrame onClose={cancel}>
        <main className="quit-jobs__body" aria-busy="true">
          <p className="quit-jobs__status">Checking for running background jobs…</p>
        </main>
      </QuitWindowFrame>
    );
  }

  if (phase === 'load-failed') {
    return (
      <QuitWindowFrame onClose={cancel}>
        <main className="quit-jobs__body">
          <h1 className="quit-jobs__title">Basil could not check for running jobs</h1>
          <p className="quit-jobs__intro">Any background jobs still running will be stopped if you quit now.</p>
          <p className="quit-jobs__error" role="alert">{error}</p>
        </main>
        <footer className="quit-jobs__footer">
          <div className="basil-modal-actions">
            <button type="button" className="basil-modal-button basil-modal-button--quiet" onClick={cancel}>Cancel</button>
            <button type="button" className="basil-modal-button basil-modal-button--quiet" onClick={() => void load()}>Try again</button>
            <button type="button" className="basil-modal-button" onClick={quitStoppingAll}>Quit and stop all jobs</button>
          </div>
        </footer>
      </QuitWindowFrame>
    );
  }

  const stopCount = running.length - keepIds.length;
  return (
    <QuitWindowFrame onClose={cancel} closeDisabled={submitting}>
      <main className="quit-jobs__body">
        <h1 className="quit-jobs__title">{headline(running.length)}</h1>
        <p className="quit-jobs__intro">
          {running.length > 0
            ? `Checked jobs stop when Basil quits. Unchecked jobs keep running without Basil, for up to ${keptHours} ${keptHours === 1 ? 'hour' : 'hours'} in all, and show up again in their task when you reopen Basil.`
            : 'Nothing is left running, so quitting will not stop anything.'}
        </p>
        {running.length > 0 && (
          <div className="quit-jobs__bulk">
            <button type="button" className="basil-modal-link" disabled={submitting} onClick={() => setKeptIds(new Set())}>Stop all</button>
            <button type="button" className="basil-modal-link" disabled={submitting} onClick={() => setKeptIds(new Set(running.map(job => job.job_id)))}>Keep all running</button>
          </div>
        )}
        <ul className="quit-jobs__list" aria-label="Background jobs">
          {jobs.map(job => (
            <QuitJobRow
              key={job.job_id}
              job={job}
              now={now}
              stopping={!keptIds.has(job.job_id)}
              disabled={submitting}
              onToggle={toggle}
            />
          ))}
        </ul>
        {connection === 'closed' && (
          <p className="quit-jobs__notice" role="status">Live updates are paused while Basil reconnects, so what you see may be out of date.</p>
        )}
        {running.length > 0 && (
          <p className="quit-jobs__summary" aria-live="polite">
            {stopCount} will stop, {keepIds.length} will keep running
          </p>
        )}
        {error && <p className="quit-jobs__error" role="alert">{error}</p>}
      </main>
      <footer className="quit-jobs__footer">
        <div className="basil-modal-actions">
          <button type="button" className="basil-modal-button basil-modal-button--quiet" disabled={submitting} onClick={cancel}>Cancel</button>
          {error && <button type="button" className="basil-modal-button basil-modal-button--quiet" onClick={quitStoppingAll}>Quit and stop all jobs</button>}
          <button type="button" className="basil-modal-button" disabled={submitting} onClick={() => void quit()}>Quit Basil</button>
        </div>
      </footer>
    </QuitWindowFrame>
  );
}
