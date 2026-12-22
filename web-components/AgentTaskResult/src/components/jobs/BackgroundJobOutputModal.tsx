import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BasilModalDialog } from '@shared/dialogs/BasilModalDialog';
import { StopAction } from '@shared/windowChrome/StopAction';
import type { BackgroundJob } from '../../services/backgroundJobsApi';
import { splitJobOutputLines } from './backgroundJobOutputLines';
import { formatJobElapsed, jobOutcome, jobRuntimeSeconds } from './backgroundJobPresentation';
import { useBackgroundJobOutput } from './useBackgroundJobOutput';

interface Props {
  /** Any task of the chain; the backend resolves it to the chain's root. */
  rootTaskId: string;
  /** The live job from the tray, so its status and clock stay current while the window is open. */
  job: BackgroundJob;
  now: number;
  onClose: () => void;
  onStop: (jobId: string) => Promise<void>;
  onDismiss: (jobId: string) => Promise<void>;
}

const FOLLOW_SLACK_PX = 8;

/** One line of the log. It is memoized because the log is read again every couple of seconds and almost every line is the same as last time. */
const OutputLine = memo(function OutputLine({ number, text }: { number: number | null; text: string }) {
  return (
    <div className="job-output__line">
      {number !== null && <span className="job-output__line-number" aria-hidden="true">{number}</span>}
      <span className="job-output__line-text">{text}</span>
    </div>
  );
});

/**
 * One job's output in the shared Basil modal, so the whole log tail can be read instead of the single latest line the tray row shows. The dialog is drawn inside the main pane (see `ModalHostContext`), so the sidebar stays usable, and it takes its card, backdrop, header, Escape and backdrop-press handling from `BasilModalDialog`. Each line of the log is its own row, starting at the same place, with a hairline between rows, and line numbers when the whole log is shown. It follows the end of the log while the person is at the bottom and stays put once they scroll up. Stop is offered while the job runs and Dismiss once it has ended, the same as on the tray row.
 */
export default function BackgroundJobOutputModal({ rootTaskId, job, now, onClose, onStop, onDismiss }: Props) {
  const running = job.status === 'running';
  const { output, loading, error } = useBackgroundJobOutput(rootTaskId, job.job_id, running);
  const outcome = jobOutcome(job);
  const text = output?.output ?? '';
  const lines = useMemo(() => splitJobOutputLines(text, output?.truncated ?? false), [text, output?.truncated]);
  const textRef = useRef<HTMLDivElement>(null);
  const followingEnd = useRef(true);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useLayoutEffect(() => {
    const element = textRef.current;
    if (element && followingEnd.current) element.scrollTop = element.scrollHeight;
  }, [text]);

  async function act(run: (jobId: string) => Promise<void>) {
    setBusy(true);
    setActionError(null);
    try {
      await run(job.job_id);
    } catch (failure) {
      setActionError(failure instanceof Error ? failure.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }

  function trackScroll() {
    const element = textRef.current;
    if (!element) return;
    followingEnd.current = element.scrollTop + element.clientHeight >= element.scrollHeight - FOLLOW_SLACK_PX;
  }

  const title = job.label || job.command_echo;
  let body;
  if (loading && !output) {
    body = <div className="job-output__empty">Loading output…</div>;
  } else if (lines.length === 0) {
    body = <div className="job-output__empty">{error ? 'The output could not be loaded.' : 'This job has not printed anything yet.'}</div>;
  } else {
    body = (
      <div ref={textRef} className="job-output__text" role="log" tabIndex={0} aria-label="Job output" onScroll={trackScroll}>
        {lines.map((line, index) => <OutputLine key={index} number={output?.truncated ? null : index + 1} text={line} />)}
      </div>
    );
  }

  return (
    <BasilModalDialog title={title} onClose={onClose} size="wide" dialogClassName="job-output" testId="job-output-modal">
      <code className="job-output__command">{job.command_echo}</code>
      <div className="job-output__status">
        <span className={`background-job--${outcome.tone}`}>
          <span className="background-job__tag">{outcome.label}</span>
        </span>
        <span className="background-job__elapsed">{formatJobElapsed(jobRuntimeSeconds(job, now))}</span>
        {running ? (
          <StopAction variant="icon" className="job-output__stop" isStopping={busy} title="Stop this job" onStop={() => void act(onStop)} />
        ) : (
          <button type="button" className="basil-modal-button basil-modal-button--quiet job-output__action" disabled={busy} onClick={() => void act(onDismiss)}>
            Dismiss
          </button>
        )}
      </div>
      {body}
      <div className="job-output__footer">
        {output?.truncated && <span>Showing the end of the output. Earlier lines are not shown.</span>}
        {running && <span>Updating every few seconds while the job runs.</span>}
        {error && output && <span className="job-output__error" role="alert">Could not refresh: {error}</span>}
        {actionError && <span className="job-output__error" role="alert">{actionError}</span>}
      </div>
    </BasilModalDialog>
  );
}
