import { formatJobElapsed, jobOutcome, jobRuntimeSeconds } from '../jobs/backgroundJobPresentation';
import { isRunning, type QuitJob } from './quitJobsMerge';

interface Props {
  job: QuitJob;
  /** The current time, so a running job's clock moves. */
  now: number;
  /** True when quitting will stop this job. Only a running job can be kept. */
  stopping: boolean;
  disabled: boolean;
  onToggle: (jobId: string) => void;
}

/**
 * One background job in the Quit window, drawn like its row in the tray of a task window: its purpose, a tag saying how it is doing, how long it has run, and the latest line it printed with a count of lines. A running job has a checkbox that says whether quitting stops it. A job that ended while the window was open keeps its row and shows how it ended, with nothing to choose.
 */
export default function QuitJobRow({ job, now, stopping, disabled, onToggle }: Props) {
  const outcome = jobOutcome(job);
  const running = isRunning(job);
  const name = job.label || job.command_echo;
  const elapsed = formatJobElapsed(jobRuntimeSeconds(job, now));
  const body = (
    <>
      {running ? (
        <input
          type="checkbox"
          className="quit-jobs__checkbox"
          checked={stopping}
          disabled={disabled}
          aria-label={`Stop ${name} when Basil quits`}
          onChange={() => onToggle(job.job_id)}
        />
      ) : (
        <span className="quit-jobs__checkbox-spacer" aria-hidden="true" />
      )}
      <span className="quit-jobs__job">
        <span className="background-job__line">
          <span className="background-job__label" title={job.command_echo}>{name}</span>
          <span className="background-job__tag">{outcome.label}</span>
          <span className="background-job__elapsed" aria-label={`Ran for ${elapsed}`}>{elapsed}</span>
        </span>
        {job.latest_line && (
          <span className="background-job__output" title={job.latest_line}>
            <span className="background-job__output-text">{job.latest_line}</span>
            {job.line_count > 1 && <span className="background-job__output-count">{job.line_count} lines</span>}
          </span>
        )}
      </span>
    </>
  );
  return (
    <li className={`background-job background-job--${outcome.tone}`} data-job-id={job.job_id}>
      {running ? <label className="quit-jobs__choice">{body}</label> : <div className="quit-jobs__choice">{body}</div>}
    </li>
  );
}
