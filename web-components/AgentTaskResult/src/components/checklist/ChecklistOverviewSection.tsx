import { useEffect, useId, useMemo, useRef, useState } from 'react';
import CollapsibleRegion from '@shared/disclosure/CollapsibleRegion';
import ExecutionDisclosureChevron from '@shared/disclosure/ExecutionDisclosureChevron';
import { useListReorderAnimation } from '@shared/motion/useListReorderAnimation';
import { useChecklist, useChecklistCounts } from '../../store/checklistStore';
import { useTaskGraphContext } from '../../store/entityGraphStore';
import { openDetachedAgentTask } from '../../services/bridge';
import { openChecklistWindow } from '../../store/checklistViewStore';
import ChecklistStatusGlyph from './ChecklistStatusGlyph';
import { checklistItemAriaLabel, OVERVIEW_ROW_LIMIT, prioritizeChecklistItems } from './checklistPresentation';

interface Props {
  rootTaskId: string;
}

interface PinnedBarProps {
  rootTaskId: string;
  visible: boolean;
}

function ChecklistOverviewBody({ rootTaskId }: Props) {
  const { entry } = useChecklist(rootTaskId);
  const { context: graphContext } = useTaskGraphContext(rootTaskId);
  const items = useMemo(() => prioritizeChecklistItems(entry.snapshot?.items ?? []), [entry.snapshot]);
  const rows = items.slice(0, OVERVIEW_ROW_LIMIT);
  const rowsRef = useRef<HTMLUListElement>(null);
  useListReorderAnimation(rowsRef, rows.map(item => item.id));

  const annotationCountByItemId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ann of graphContext?.incoming_annotations ?? []) {
      if (ann.target_checklist_item_id) {
        counts.set(ann.target_checklist_item_id, (counts.get(ann.target_checklist_item_id) ?? 0) + 1);
      }
    }
    return counts;
  }, [graphContext?.incoming_annotations]);

  const sharedWithTasks = graphContext?.shared_with_tasks ?? {};
  const sharedChecklistItems = graphContext?.shared_checklist_items ?? [];

  return (
    <>
      {entry.state === 'error' && <p className="checklist-overview__error" role="alert">The checklist could not be refreshed. {entry.error}</p>}
      <ul className="checklist-overview__rows" aria-label="Checklist items" ref={rowsRef}>
        {rows.map(item => {
          const annCount = annotationCountByItemId.get(item.id) ?? 0;
          const sharedPeers = sharedWithTasks[item.id] ?? [];
          return (
            <li key={item.id} data-flip-key={item.id}>
              <button
                type="button"
                className="checklist-overview__row"
                aria-label={checklistItemAriaLabel(item)}
                onClick={() => openChecklistWindow(rootTaskId, item.id)}
              >
                <ChecklistStatusGlyph status={item.status} />
                <span className="checklist-overview__text">
                  <span className="checklist-overview__row-title">{item.title}</span>
                  {(item.status === 'waiting_user' || item.status === 'waiting_external') && item.waiting_on && (
                    <span className="checklist-overview__row-sub">{item.waiting_on}</span>
                  )}
                  {(annCount > 0 || sharedPeers.length > 0) && (
                    <span className="checklist-overview__row-sub">
                      {sharedPeers.length > 0 ? `Shared with ${sharedPeers.map(p => p.task_title).slice(0, 2).join(', ')}` : ''}
                      {sharedPeers.length > 0 && annCount > 0 ? ' · ' : ''}
                      {annCount > 0 ? `${annCount} linked ${annCount === 1 ? 'note' : 'notes'}` : ''}
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {sharedChecklistItems.length > 0 && (
        <div className="checklist-overview__shared" aria-label="Shared checklist items">
          <div className="checklist-overview__shared-heading">Shared from other tasks</div>
          <ul className="checklist-overview__rows">
            {sharedChecklistItems.slice(0, 3).map(sitem => (
              <li key={sitem.item_id}>
                <button
                  type="button"
                  className="checklist-overview__row"
                  onClick={() => {
                    if (sitem.owner_root_task_id) openDetachedAgentTask(sitem.owner_root_task_id);
                  }}
                >
                  <ChecklistStatusGlyph status={sitem.status as 'pending' | 'in_progress' | 'waiting_user' | 'waiting_external' | 'done' | 'dropped'} />
                  <span className="checklist-overview__text">
                    <span className="checklist-overview__row-title">{sitem.title}</span>
                    <span className="checklist-overview__row-sub">
                      {sitem.owner_task_title}
                      {sitem.has_pending_decision ? ' · Decision pending' : ''}
                      {sitem.note ? ` · ${sitem.note}` : ''}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <button type="button" className="checklist-overview__open" onClick={() => openChecklistWindow(rootTaskId)}>
        {items.length > rows.length ? `Show all ${items.length}` : 'Open checklist'}
      </button>
    </>
  );
}

/**
 * The checklist's short form, at the top of the Run overview. It lists the few items that matter most (what needs the reader first), one line each with its status mark, and "Show all" opens the full checklist window. It renders nothing until the chain has items, and a row opens the window on that item.
 */
export default function ChecklistOverviewSection({ rootTaskId }: Props) {
  const { entry } = useChecklist(rootTaskId);
  const counts = useChecklistCounts(rootTaskId);
  const items = useMemo(() => prioritizeChecklistItems(entry.snapshot?.items ?? []), [entry.snapshot]);

  if (items.length === 0 && counts.total === 0) return null;
  const needsInput = counts.waitingUser;

  return (
    <section className="checklist-overview" aria-label="Checklist">
      <header className="checklist-overview__header">
        <h3 className="checklist-overview__title">Checklist</h3>
        <span className="checklist-overview__count">{counts.done} of {counts.total} done</span>
        {needsInput > 0 && <span className="checklist-overview__flag">{needsInput} need{needsInput === 1 ? 's' : ''} your input</span>}
        {counts.closed && <span className="checklist-overview__stopped">Tracking stopped</span>}
      </header>
      <ChecklistOverviewBody rootTaskId={rootTaskId} />
    </section>
  );
}

/**
 * Pinned, initially collapsed Checklist card mounted directly above the scrolling Run overview body once the inline ChecklistOverviewSection scrolls out of view. Clicking the header expands the checklist in place; scrolling back to the top auto-collapses this pinned bar so the inline card seamlessly takes over.
 */
export function ChecklistOverviewPinnedBar({ rootTaskId, visible }: PinnedBarProps) {
  const { entry } = useChecklist(rootTaskId);
  const counts = useChecklistCounts(rootTaskId);
  const items = useMemo(() => prioritizeChecklistItems(entry.snapshot?.items ?? []), [entry.snapshot]);
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();

  useEffect(() => {
    if (!visible) setExpanded(false);
  }, [visible, rootTaskId]);

  if (items.length === 0 && counts.total === 0) return null;
  const needsInput = counts.waitingUser;

  return (
    <CollapsibleRegion expanded={visible} className="checklist-overview-pinned-region">
      <section
        className={`checklist-overview checklist-overview--pinned${expanded ? ' is-expanded' : ''}`}
        aria-label="Pinned checklist"
      >
        <button
          type="button"
          className="checklist-overview__pinned-toggle"
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={() => setExpanded(open => !open)}
        >
          <span className="checklist-overview__header">
            <span className="checklist-overview__title">Checklist</span>
            <span className="checklist-overview__count">{counts.done} of {counts.total} done</span>
            {needsInput > 0 && <span className="checklist-overview__flag">{needsInput} need{needsInput === 1 ? 's' : ''} your input</span>}
            {counts.closed && <span className="checklist-overview__stopped">Tracking stopped</span>}
          </span>
          <ExecutionDisclosureChevron expanded={expanded} color="currentColor" />
        </button>
        <CollapsibleRegion expanded={expanded} id={bodyId}>
          <div className="checklist-overview__pinned-body">
            <ChecklistOverviewBody rootTaskId={rootTaskId} />
          </div>
        </CollapsibleRegion>
      </section>
    </CollapsibleRegion>
  );
}
