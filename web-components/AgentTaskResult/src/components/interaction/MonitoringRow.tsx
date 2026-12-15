import { useId, useMemo, useState, type ReactNode } from 'react';
import CollapsiblePresence from '@shared/disclosure/CollapsiblePresence';
import ExecutionDisclosureChevron from '@shared/disclosure/ExecutionDisclosureChevron';
import { formatTimestampForDisplay, useDateDisplayPreferences } from '../../app/display/dateDisplay';
import type { UserInteraction } from './userInteractions';

const SUMMARY_LIMIT = 140;

/** What the newest check was for: the agent's explanation when it gave one, otherwise the first line of the command. */
export function latestCheckSummary(check: UserInteraction): string {
  const text = (check.purpose || check.prompt.split('\n')[0] || '').replace(/\s+/g, ' ').trim();
  return text.length > SUMMARY_LIMIT ? `${text.slice(0, SUMMARY_LIMIT - 1)}…` : text;
}

/**
 * One row standing in for a run of routine read-only checks, such as a run polling a background job.
 * It says how many checks there were and what the latest one was for, and opens to the original cards, so nothing is hidden, only folded.
 */
export default function MonitoringRow({ checks, children }: { checks: UserInteraction[]; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const regionId = useId();
  const dateDisplay = useDateDisplayPreferences();
  const latest = checks[checks.length - 1];
  const latestTime = useMemo(
    () => (latest ? formatTimestampForDisplay(latest.askedAt, dateDisplay) : ''),
    [latest, dateDisplay],
  );
  if (!latest) return null;
  const summary = latestCheckSummary(latest);

  return (
    <section className="monitoring-row" aria-label={`Monitoring, ${checks.length} read-only checks`}>
      <button
        type="button"
        className="monitoring-row__toggle"
        aria-expanded={expanded}
        aria-controls={regionId}
        onClick={() => setExpanded(current => !current)}
      >
        <span className="monitoring-row__meta">
          <span className="monitoring-row__title">Monitoring</span>
          <span className="monitoring-row__count">{`${checks.length} read-only checks`}</span>
          {latestTime && <span className="monitoring-row__time">{`latest ${latestTime}`}</span>}
          {summary && <span className="monitoring-row__summary">{summary}</span>}
        </span>
        <ExecutionDisclosureChevron expanded={expanded} color="var(--secondary)" />
      </button>
      <CollapsiblePresence visible={expanded} id={regionId}>
        <div className="monitoring-row__body">
          {children}
        </div>
      </CollapsiblePresence>
    </section>
  );
}
