import { useRef, useState, type ReactNode } from 'react';
import CollapsiblePresence from '@shared/disclosure/CollapsiblePresence';
import { useListReorderAnimation } from '@shared/motion/useListReorderAnimation';
import { WindowControlButton } from '@shared/windowChrome/WindowControlButton';
import { setDecisionsHandledOpen, useDecisionsHandledOpen } from '../../store/checklistViewStore';
import { isRowRestoreClick } from '../interaction/dockRowClick';
import { handledSummary, type DecisionItem } from './decisionPresentation';

/** How many handled decisions are drawn at first, and how many more each press of the older button adds, so a task with hundreds of finished decisions does not draw them all at once. */
export const HANDLED_PAGE_SIZE = 20;

interface Props {
  items: readonly DecisionItem[];
  /** Draws one card, so a handled card behaves exactly like the same card among the open ones. */
  renderCard: (item: DecisionItem) => ReactNode;
}

/**
 * The decisions that are finished: sent to Basil, done or dismissed. On a long task they come to outnumber the ones still waiting, so they sit under the open ones behind one slim header that says how many there are and of what kind, and open when the reader wants to look back or take one back. Only the most recent are drawn at first, and a button at the foot of the list draws more.
 */
export default function DecisionsHandled({ items, renderCard }: Props) {
  const open = useDecisionsHandledOpen();
  const listRef = useRef<HTMLUListElement>(null);
  const [drawn, setDrawn] = useState(HANDLED_PAGE_SIZE);
  const visible = items.slice(0, drawn);
  const older = items.length - visible.length;
  useListReorderAnimation(listRef, visible.map(item => item.id));
  if (items.length === 0) return null;

  return (
    <section className="decisions-handled" aria-label="Handled decisions" data-flip-key="handled">
      <header
        className="decisions-handled__header"
        onClick={event => { if (isRowRestoreClick(event)) setDecisionsHandledOpen(!open); }}
      >
        <h3 className="decisions-handled__title">Handled</h3>
        <span className="decisions-handled__count">{items.length}</span>
        <span className="decisions-handled__summary">{handledSummary(items)}</span>
        <WindowControlButton
          kind="collapse"
          label={open ? 'Hide handled decisions' : 'Show handled decisions'}
          className="decisions-handled__toggle"
          collapsed={!open}
          pressed={open}
          onClick={() => setDecisionsHandledOpen(!open)}
        />
      </header>
      <CollapsiblePresence visible={open} className="decisions-handled__body">
        <ul className="decisions__list" aria-label="Handled decisions" ref={listRef}>
          {visible.map(renderCard)}
        </ul>
        {older > 0 && (
          <div className="decisions-handled__older">
            <span className="decisions-handled__older-count">{older} older not shown</span>
            <WindowControlButton
              kind="collapse"
              label={`Show ${Math.min(older, HANDLED_PAGE_SIZE)} older handled decisions`}
              className="decisions-handled__toggle"
              collapsed
              onClick={() => setDrawn(count => count + HANDLED_PAGE_SIZE)}
            />
          </div>
        )}
      </CollapsiblePresence>
    </section>
  );
}
