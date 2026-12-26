import { useCallback, useEffect, useRef, useState } from 'react';
import CollapsiblePresence from '@shared/disclosure/CollapsiblePresence';
import CollapsibleRegion from '@shared/disclosure/CollapsibleRegion';
import { useBackgroundJobs } from '../../store/backgroundJobsStore';
import type { BackgroundJob } from '../../services/backgroundJobsApi';
import BackgroundJobOutputModal from './BackgroundJobOutputModal';
import { formatJobElapsed, jobOutcome, jobRuntimeSeconds, jobsSummary } from './backgroundJobPresentation';
import { Chevron } from '@shared/icons/Chevron';
import { useNow } from './useNow';

interface Props {
  /** Any task of the chain. The jobs belong to the whole chain, so the tray stays put from one turn to the next. */
  rootTaskId: string;
}

const FINISH_NOTICE_MS = 2500;

function JobRow({ job, now, onStop, onDismiss, onViewOutput }: {
  job: BackgroundJob;
  now: number;
  onStop: (jobId: string) => Promise<void>;
  onDismiss: (jobId: string) => Promise<void>;
  onViewOutput: (jobId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const outcome = jobOutcome(job);
  const running = job.status === 'running';

  async function act(run: (jobId: string) => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await run(job.job_id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={`background-job background-job--${outcome.tone}`} data-job-id={job.job_id}>
      <div className="background-job__line">
        <span className="background-job__label" title={job.command_echo}>{job.label || job.command_echo}</span>
        <span className="background-job__tag">{outcome.label}</span>
        <span className="background-job__elapsed" aria-label={`Ran for ${formatJobElapsed(jobRuntimeSeconds(job, now))}`}>
          {formatJobElapsed(jobRuntimeSeconds(job, now))}
        </span>
        <button type="button" className="background-job__action" onClick={() => onViewOutput(job.job_id)}>
          View output
        </button>
        {running ? (
          <button type="button" className="background-job__action background-job__action--stop" disabled={busy} onClick={() => void act(onStop)}>
            Stop
          </button>
        ) : (
          <button type="button" className="background-job__action" disabled={busy} onClick={() => void act(onDismiss)}>
            Dismiss
          </button>
        )}
      </div>
      {job.latest_line && (
        <div className="background-job__output" title={job.latest_line}>
          <span className="background-job__output-text">{job.latest_line}</span>
          {job.line_count > 1 && <span className="background-job__output-count">{job.line_count} lines</span>}
        </div>
      )}
      {error && <div className="background-job__error" role="alert">{error}</div>}
    </li>
  );
}

/**
 * The commands this task chain runs in the background, pinned above the follow-up box so they stay in view across turns while other work goes on. It appears only while the chain has jobs. A running job shows its purpose, how long it has run and its latest output, with a Stop button; a finished one stays, with how it ended, until it is dismissed. Folding it leaves one header row that still says how many are running, and a job that ends while it is folded is announced there for a moment.
 */
export default function BackgroundJobsTray({ rootTaskId }: Props) {
  const { entry, actions } = useBackgroundJobs(rootTaskId);
  const jobs = entry.jobs;
  const runningCount = jobs.filter(job => job.status === 'running').length;
  const now = useNow(runningCount > 0);
  const [folded, setFolded] = useState(false);
  const [justFinished, setJustFinished] = useState(false);
  const previousRunning = useRef(runningCount);
  const [viewingJobId, setViewingJobId] = useState<string | null>(null);
  const viewingJob = jobs.find(job => job.job_id === viewingJobId);
  const closeOutput = useCallback(() => setViewingJobId(null), []);

  useEffect(() => {
    const ended = runningCount < previousRunning.current;
    previousRunning.current = runningCount;
    if (!ended) return undefined;
    setJustFinished(true);
    const timer = window.setTimeout(() => setJustFinished(false), FINISH_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [runningCount]);

  return (
    <CollapsiblePresence visible={jobs.length > 0} className="background-jobs-region">
      <section className="background-jobs" aria-label="Background jobs">
        <header className="background-jobs__header">
          <button
            type="button"
            className="background-jobs__toggle"
            aria-expanded={!folded}
            onClick={() => setFolded(value => !value)}
          >
            <Chevron className="background-jobs__chevron" direction={folded ? 'right' : 'down'} />
            <span className="background-jobs__title">Background jobs</span>
            <span className={`background-jobs__summary${justFinished && folded ? ' is-announcing' : ''}`} aria-live="polite">
              {jobsSummary(jobs)}
            </span>
          </button>
        </header>
        <CollapsibleRegion expanded={!folded} className="background-jobs__fold">
          <ul className="background-jobs__list">
            {jobs.map(job => (
              <JobRow key={job.job_id} job={job} now={now} onStop={actions.stop} onDismiss={actions.dismiss} onViewOutput={setViewingJobId} />
            ))}
          </ul>
        </CollapsibleRegion>
        {viewingJob && (
          <BackgroundJobOutputModal
            rootTaskId={rootTaskId}
            job={viewingJob}
            now={now}
            onClose={closeOutput}
            onStop={actions.stop}
            onDismiss={async jobId => { await actions.dismiss(jobId); closeOutput(); }}
          />
        )}
      </section>
    </CollapsiblePresence>
  );
}
