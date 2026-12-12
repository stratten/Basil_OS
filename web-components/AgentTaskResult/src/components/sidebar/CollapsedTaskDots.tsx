import { useEffect, useState } from 'react';
import AgentTaskActiveIndicator from '@shared/status/AgentTaskActiveIndicator';
import NativeSymbolIcon from '@shared/icons/NativeSymbolIcon';
import { describeFollowUpDue } from '../../app/display/followUpTime';
import type { AgentTaskRowProps } from './AgentTaskRow';
import { collapsedDotItems, collapsedDotLabel } from './collapsedDotSelection';
import { isActiveStatus } from './sidebarItemBuilders';
import { StatusIcon } from './SidebarIcons';

const CLOCK_TICK_MS = 60_000;

/** The current time, refreshed each minute, so a task drops out of the dots when its day is up without anything else having to change. */
function useMinuteClock(): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return nowMs;
}

function DotGlyph({ item, waitingToCheck }: { item: AgentTaskRowProps; waitingToCheck: boolean }) {
  if (item.needsApproval && !item.isSelected) {
    return <span className="agent-task-processing-spinner agent-task-processing-spinner--attention approval-attention" aria-hidden="true" />;
  }
  if (isActiveStatus(item.status)) {
    return <AgentTaskActiveIndicator status={item.status === 'awaitingInput' || item.status === 'paused' ? item.status : 'processing'} />;
  }
  if (waitingToCheck) return <NativeSymbolIcon name="refresh" size={10} />;
  return <StatusIcon status={item.status} resultSeverity={item.resultSeverity} size={8} />;
}

/**
 * One small dot for each task with activity in the last day, in the narrow strip the task list folds into. A dot has the same status mark as the task's row, and a blue dot beside it while the task has something the reader has not seen.
 * It lets a reader who keeps a handful of tasks going all day move between them without opening the full list. A dot answers the gestures its row does: pressing opens that task, double-clicking opens it in its own window, and right-clicking opens the row's menu.
 */
export default function CollapsedTaskDots({ items }: { items: readonly AgentTaskRowProps[] }) {
  const nowMs = useMinuteClock();
  const dots = collapsedDotItems(items, nowMs);
  if (dots.length === 0) return null;
  return (
    <nav className="collapsed-task-dots" aria-label="Tasks with recent activity">
      {dots.map(item => {
        const waitingToCheck = Boolean(item.nextFollowUpAt) && !isActiveStatus(item.status) && describeFollowUpDue(item.nextFollowUpAt!) !== null;
        const label = collapsedDotLabel(item.title, { ...item, waitingToCheck });
        const unread = item.hasUnreadResult && !item.isSelected;
        return (
          <button
            key={item.id}
            type="button"
            className={`collapsed-task-dot${item.isSelected ? ' is-selected' : ''}`}
            aria-label={label}
            aria-pressed={item.isSelected}
            title={label}
            data-tooltip-instant=""
            data-tooltip-placement="right"
            onClick={() => item.onSelect(item.id)}
            onDoubleClick={() => item.onDetach?.(item.id)}
            onContextMenu={event => item.onContextMenu?.(event, item.id)}
          >
            <span className="collapsed-task-dot__glyph"><DotGlyph item={item} waitingToCheck={waitingToCheck} /></span>
            {unread && <span className="collapsed-task-dot__unread" aria-hidden="true" />}
          </button>
        );
      })}
    </nav>
  );
}
