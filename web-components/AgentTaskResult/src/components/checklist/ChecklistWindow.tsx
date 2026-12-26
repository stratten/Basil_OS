import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ModalCloseButton } from '@shared/dialogs/ModalCloseButton';
import CollapsiblePresence from '@shared/disclosure/CollapsiblePresence';
import { useDateDisplayPreferences } from '@shared/format/dateDisplayStore';
import { formatBackendTimestampForDisplay } from '@shared/format/timestampDisplay';
import TokenizedSelect from '@shared/inputs/TokenizedSelect';
import { useListReorderAnimation } from '@shared/motion/useListReorderAnimation';
import type { ChecklistItem } from '../../services/checklistApi';
import { checklistActions, useChecklist, useChecklistCounts } from '../../store/checklistStore';
import { DockCircleIcon } from '@shared/windowChrome/CircleControlIcons';
import {
  closeChecklistWindow,
  setDecisionsPresentation,
  useChecklistWindowItemId,
  useChecklistWindowRoot,
  useDecisionsPresentation,
} from '../../store/checklistViewStore';
import { DecisionActions, DecisionButton } from '../interaction/DecisionButton';
import ChecklistAddForm from './ChecklistAddForm';
import ChecklistItemDetail from './ChecklistItemDetail';
import ChecklistNotesEditor from './ChecklistNotesEditor';
import ChecklistStatusGlyph from './ChecklistStatusGlyph';
import DecisionsLayoutButton from './DecisionsLayoutButton';
import DecisionsNavigator from './DecisionsNavigator';
import DecisionsSection from './DecisionsSection';
import { decisionState, hasProposal, isDecisionOpen, openDecisionCount } from './decisionPresentation';
import {
  CHECKLIST_SORT_COLUMN_LABEL,
  CHECKLIST_SORT_DEFAULT_DIRECTION,
  DEFAULT_CHECKLIST_SORT,
  checklistItemAriaLabel,
  checklistSortDirectionLabel,
  isInferredDone,
  isOpenStatus,
  prioritizeChecklistItems,
  sortChecklistItems,
  type ChecklistSort,
  type ChecklistSortColumn,
} from './checklistPresentation';

interface Props {
  rootTaskId: string;
  onNavigateRun?: (runId: string) => void;
  /** True while an approval or checkpoint is on screen. The window stays mounted (so nothing typed is lost) but steps aside. */
  yielding?: boolean;
  /** Hands one message of decisions to Basil and rejects when it could not be handed over. Without it decisions can be staged but not sent. */
  deliverDecisions?: (text: string, itemIds: string[]) => Promise<unknown>;
}

type Tab = 'items' | 'decisions' | 'notes';
type Filter = 'open' | 'all' | 'archived';

const SORT_OPTIONS = (Object.keys(CHECKLIST_SORT_COLUMN_LABEL) as ChecklistSortColumn[]).map(value => ({ value, label: CHECKLIST_SORT_COLUMN_LABEL[value] }));

/** The farthest an item is slid when others above it change, and the most fading copies made when many items leave at once, so a filter change on a long checklist swaps the list instead of sweeping and cloning every row. */
const ITEM_SLIDE_LIMIT_PX = 320;
const ITEM_LEAVING_COPY_LIMIT = 12;
/** How long an item the reader was sent to keeps its highlight ring. The ring fades out through the transition in checklist.css. */
const TARGET_HIGHLIGHT_MS = 2400;

function filterItems(items: readonly ChecklistItem[], filter: Filter): ChecklistItem[] {
  if (filter === 'archived') {
    return items.filter(item => item.archived_at).sort((left, right) => right.updated_at.localeCompare(left.updated_at));
  }
  const visible = prioritizeChecklistItems(items);
  return filter === 'open' ? visible.filter(item => isOpenStatus(item.status)) : visible;
}

/**
 * Everything about a chain's checklist in one modal: every item (done and archived too), each item's step log and references, the working notes, and the actions to add, edit, archive and close. It opens only when the reader asks, and steps aside for approvals and checkpoints.
 */
export default function ChecklistWindow({ rootTaskId, onNavigateRun, yielding = false, deliverDecisions }: Props) {
  const windowRoot = useChecklistWindowRoot();
  const targetItemId = useChecklistWindowItemId();
  const isOpen = windowRoot === rootTaskId;
  const { entry, refresh } = useChecklist(rootTaskId, isOpen);
  const counts = useChecklistCounts(rootTaskId);
  const [tab, setTab] = useState<Tab>('items');
  const [filter, setFilter] = useState<Filter>('open');
  const [sort, setSort] = useState<ChecklistSort>(DEFAULT_CHECKLIST_SORT);
  const dateDisplay = useDateDisplayPreferences();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [sentSignal, setSentSignal] = useState(0);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const targetApplied = useRef<string | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const itemsRef = useRef<HTMLUListElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const openedOnDecisions = useRef(false);
  const presentation = useDecisionsPresentation();
  const actions = useMemo(() => checklistActions(rootTaskId), [rootTaskId]);
  const snapshot = entry.snapshot;
  const items = snapshot?.items ?? [];
  const openCount = items.filter(item => !item.archived_at && isOpenStatus(item.status)).length;
  const archivedCount = items.filter(item => item.archived_at).length;
  const decisionCount = items.filter(hasProposal).length;
  const openDecisions = openDecisionCount(items);
  const visible = useMemo(() => sortChecklistItems(filterItems(items, filter), sort), [items, filter, sort]);
  useListReorderAnimation(itemsRef, visible.map(item => item.id), { maxSlidePx: ITEM_SLIDE_LIMIT_PX, maxLeavingCopies: ITEM_LEAVING_COPY_LIMIT });

  useEffect(() => {
    if (!isOpen) return undefined;
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cardRef.current?.focus();
    openedOnDecisions.current = false;
    return () => {
      returnFocus.current?.focus();
      setMessage(null);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !targetItemId) return;
    setTab('items');
    setExpandedId(targetItemId);
  }, [isOpen, targetItemId]);

  // Once the checklist is known, show the item the reader was sent to: switch to the filter that lists it and ring it. The checklist can still be loading when the window opens, so this waits for the item to appear, and applies once per request so a later refresh never moves the reader again.
  useEffect(() => {
    if (!isOpen) {
      targetApplied.current = null;
      setHighlightId(null);
      return;
    }
    if (!targetItemId || targetApplied.current === targetItemId) return;
    const target = items.find(item => item.id === targetItemId);
    if (!target) return;
    targetApplied.current = targetItemId;
    setFilter(target.archived_at ? 'archived' : isOpenStatus(target.status) ? 'open' : 'all');
    setHighlightId(targetItemId);
  }, [isOpen, targetItemId, items]);

  // Bring the ringed item to the top of the list, which on a long checklist is otherwise below the fold, and drop the ring after a moment.
  useEffect(() => {
    if (!highlightId) return undefined;
    const row = Array.from(itemsRef.current?.children ?? []).find(child => child.getAttribute('data-flip-key') === highlightId);
    if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'start', behavior: 'smooth' });
    const timer = window.setTimeout(() => setHighlightId(null), TARGET_HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [highlightId]);

  // Opening the window with decisions waiting lands on them, once the checklist is known and only if the reader has not asked for an item. While decisions are shown in the page the window opens on the items instead, since the decisions are already in front of the reader.
  useEffect(() => {
    if (!isOpen || !snapshot || openedOnDecisions.current) return;
    openedOnDecisions.current = true;
    if (!targetItemId && presentation === 'window' && snapshot.counts.decisions_open > 0) setTab('decisions');
  }, [isOpen, snapshot, targetItemId, presentation]);

  // The Decisions tab disappears when the last proposal does, so a reader left on it is returned to the items.
  useEffect(() => {
    if (tab === 'decisions' && snapshot && decisionCount === 0) setTab('items');
  }, [tab, snapshot, decisionCount]);

  // A send that Basil took in whole, with no decision left to answer, has nothing more for the reader to do here, so the window closes and leaves them on the task. The count is looked at once, on the render that follows the send, so a later change to the decisions never closes the window on its own.
  useEffect(() => {
    if (sentSignal === 0) return;
    setSentSignal(0);
    if (isOpen && openDecisions === 0) closeChecklistWindow();
  }, [sentSignal, isOpen, openDecisions]);

  if (!isOpen) return null;

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeChecklistWindow();
    }
  }

  function dockDecisions() {
    setDecisionsPresentation('inline');
    closeChecklistWindow();
  }

  async function toggleClosed() {
    setMessage(null);
    try {
      await actions.closeList(!snapshot?.closed_at);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The checklist could not be updated.');
    }
  }

  const loading = entry.state === 'loading' && !snapshot;
  const failed = entry.state === 'error' && !snapshot;
  const emptyText = filter === 'open' && items.length > 0
    ? 'Nothing is open. Switch to All to see finished items.'
    : filter === 'archived'
      ? 'No archived items.'
      : 'No items yet. Add what still needs to happen.';

  return (
    <div className="checklist-window-region" hidden={yielding} {...(yielding ? { inert: '' } : {})}>
      <div className="overlay-backdrop checklist-window-backdrop" onClick={closeChecklistWindow}>
        <div
          ref={cardRef}
          className="overlay-card checklist-window"
          role="dialog"
          aria-modal="true"
          aria-labelledby="checklist-window-title"
          tabIndex={-1}
          onClick={event => event.stopPropagation()}
          onKeyDown={handleKeyDown}
        >
          <header className="checklist-window__header">
            <ModalCloseButton onClose={closeChecklistWindow} closeOnEscape={false} />
            <div className="checklist-window__heading">
              <h2 id="checklist-window-title" className="overlay-title checklist-window__title">Checklist</h2>
              <span className="checklist-window__count">{counts.done} of {counts.total} done{snapshot?.closed_at ? ', tracking stopped' : ''}</span>
            </div>
          </header>

          <div className="checklist-tabs" role="tablist" aria-label="Checklist sections">
            <button type="button" role="tab" id="checklist-tab-items" aria-selected={tab === 'items'} aria-controls="checklist-panel" className={`checklist-tab${tab === 'items' ? ' is-selected' : ''}`} onClick={() => setTab('items')}>Items</button>
            {decisionCount > 0 && (
              <button type="button" role="tab" id="checklist-tab-decisions" aria-selected={tab === 'decisions'} aria-controls="checklist-panel" className={`checklist-tab${tab === 'decisions' ? ' is-selected' : ''}`} onClick={() => setTab('decisions')}>
                Decisions{openDecisions > 0 ? ` ${openDecisions}` : ''}
              </button>
            )}
            <button type="button" role="tab" id="checklist-tab-notes" aria-selected={tab === 'notes'} aria-controls="checklist-panel" className={`checklist-tab${tab === 'notes' ? ' is-selected' : ''}`} onClick={() => setTab('notes')}>Notes</button>
          </div>

          {message && <p className="checklist-window__message" role="alert">{message}</p>}

          <div id="checklist-panel" className="checklist-window__panel" role="tabpanel" aria-labelledby={tab === 'items' ? 'checklist-tab-items' : tab === 'decisions' ? 'checklist-tab-decisions' : 'checklist-tab-notes'}>
            {loading && <p className="checklist-window__quiet" role="status">Loading the checklist...</p>}
            {failed && (
              <div className="checklist-window__failure" role="alert">
                <p>The checklist could not be loaded. {entry.error}</p>
                <button type="button" className="checklist-button" onClick={() => void refresh()}>Try again</button>
              </div>
            )}
            {snapshot && tab === 'items' && (
              <>
                <ChecklistAddForm actions={actions} />
                <div className="checklist-toolbar">
                  <div className="checklist-filters" role="group" aria-label="Which items to show">
                    {([['open', `Open ${openCount}`], ['all', `All ${items.length - archivedCount}`], ['archived', `Archived ${archivedCount}`]] as const).map(([value, label]) => (
                      <button key={value} type="button" className={`checklist-filter${filter === value ? ' is-selected' : ''}`} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>
                    ))}
                  </div>
                  <div className="checklist-sort" role="group" aria-label="How to order the items">
                    <span className="checklist-sort__label">Sort</span>
                    <TokenizedSelect<ChecklistSortColumn>
                      className="checklist-sort__select"
                      ariaLabel="Order the checklist by"
                      value={sort.column}
                      options={SORT_OPTIONS}
                      onValueChange={column => setSort({ column, direction: CHECKLIST_SORT_DEFAULT_DIRECTION[column] })}
                    />
                    {sort.column !== 'default' && (
                      <button
                        type="button"
                        className="checklist-button checklist-sort__direction"
                        onClick={() => setSort(current => ({ column: current.column, direction: current.direction === 'asc' ? 'desc' : 'asc' }))}
                      >
                        {checklistSortDirectionLabel(sort.column, sort.direction)}
                      </button>
                    )}
                  </div>
                </div>
                <ul
                  className={`checklist-window__items${visible.length === 0 ? ' is-empty' : ''}`}
                  aria-label="Checklist items"
                  aria-hidden={visible.length === 0 ? true : undefined}
                  ref={itemsRef}
                >
                  {visible.map(item => {
                    const expanded = expandedId === item.id;
                    return (
                      <li key={item.id} data-flip-key={item.id} className={`checklist-window__item${expanded ? ' is-expanded' : ''}${highlightId === item.id ? ' is-targeted' : ''}`}>
                        <button
                          type="button"
                          className="checklist-row"
                          aria-expanded={expanded}
                          aria-label={checklistItemAriaLabel(item)}
                          onClick={() => setExpandedId(expanded ? null : item.id)}
                        >
                          <ChecklistStatusGlyph status={item.status} />
                          <span className="checklist-row__text">
                            <span className="checklist-row__title">{item.title}</span>
                            {(item.status === 'waiting_user' || item.status === 'waiting_external') && item.waiting_on && (
                              <span className="checklist-row__sub">{item.waiting_on}</span>
                            )}
                            {(sort.column === 'created_at' || sort.column === 'updated_at') && (
                              <span className="checklist-row__date">
                                {sort.column === 'created_at' ? 'Created' : 'Updated'} {formatBackendTimestampForDisplay(item[sort.column], dateDisplay)}
                              </span>
                            )}
                          </span>
                          {hasProposal(item) && isDecisionOpen(decisionState(item)) && <span className="checklist-row__tag checklist-row__tag--decision">Decision</span>}
                          {isInferredDone(item) && <span className="checklist-row__tag" title="Basil marked this done from what it could see. Open it to confirm or reopen it.">Inferred</span>}
                          {item.required && <span className="checklist-row__tag">Required</span>}
                          {item.origin === 'carried' && <span className="checklist-row__tag checklist-row__tag--quiet">Carried</span>}
                        </button>
                        <CollapsiblePresence visible={expanded}>
                          <ChecklistItemDetail
                            rootTaskId={rootTaskId}
                            item={item}
                            actions={actions}
                            onNavigateRun={onNavigateRun ? runId => { closeChecklistWindow(); onNavigateRun(runId); } : undefined}
                            onReport={setMessage}
                          />
                        </CollapsiblePresence>
                      </li>
                    );
                  })}
                </ul>
                <CollapsiblePresence visible={visible.length === 0} className="checklist-window__quiet-region">
                  <p className="checklist-window__quiet">{emptyText}</p>
                </CollapsiblePresence>
                {snapshot.exists && (
                  <div className="checklist-window__footer">
                    <p className="checklist-window__footer-text">
                      {snapshot.closed_at
                        ? 'Tracking is stopped, so Basil is not using this checklist.'
                        : 'Basil keeps this checklist up to date while it works.'}
                    </p>
                    <button type="button" className="checklist-button" onClick={() => void toggleClosed()}>
                      {snapshot.closed_at ? 'Resume tracking' : 'Stop tracking'}
                    </button>
                  </div>
                )}
              </>
            )}
            {snapshot && tab === 'decisions' && (
              <>
                <div className="checklist-window__decisions-controls">
                  <DecisionsNavigator items={items} />
                  <DecisionActions className="checklist-window__decisions-actions">
                    <DecisionsLayoutButton items={items} />
                    <DecisionButton
                      tone="neutral"
                      icon={<DockCircleIcon />}
                      label="Show decisions in the request"
                      title="move open decisions back into the request"
                      onClick={dockDecisions}
                    />
                  </DecisionActions>
                </div>
                <DecisionsSection items={items} actions={actions} deliver={deliverDecisions} onAllSent={() => setSentSignal(count => count + 1)} />
              </>
            )}
            {snapshot && tab === 'notes' && (
              <ChecklistNotesEditor notes={snapshot.notes} maxChars={snapshot.notes_max_chars} actions={actions} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
