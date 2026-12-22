import { useMemo } from 'react';
import CollapsiblePresence from '@shared/disclosure/CollapsiblePresence';
import CollapsibleRegion from '@shared/disclosure/CollapsibleRegion';
import { WindowControlButton } from '@shared/windowChrome/WindowControlButton';
import { PopOutCircleIcon } from '@shared/windowChrome/CircleControlIcons';
import { checklistActions, useChecklist } from '../../store/checklistStore';
import {
  openChecklistWindow,
  setDecisionsCollapsed,
  setDecisionsPresentation,
  useDecisionsCollapsed,
  useDecisionsPresentation,
} from '../../store/checklistViewStore';
import { DecisionActions, DecisionButton } from '../interaction/DecisionButton';
import { isRowRestoreClick } from '../interaction/dockRowClick';
import DecisionsLayoutButton from './DecisionsLayoutButton';
import DecisionsNavigator from './DecisionsNavigator';
import DecisionsSection from './DecisionsSection';
import { openDecisionCount } from './decisionPresentation';

interface Props {
  rootTaskId: string;
  /** Hands one message of decisions to Basil and rejects when it could not be handed over. Without it decisions can be staged but not sent. */
  deliverDecisions?: (text: string, itemIds: string[]) => Promise<unknown>;
}

/**
 * A click anywhere on the header folds and unfolds it, as the chevron does; a click on one of its buttons does that button's own action, and the end of a text selection does neither.
 *
 * The decisions Basil is waiting on, shown under the run's activity card and above the note and follow-up boxes, outside the scrolling body, so they are always in the same place however long the latest request and result are, and answering them is not a trip to another window. Its height is capped and its body scrolls inside it, so a long list never pushes the request out of view. It appears only while a decision is open and the reader has not moved decisions to the checklist window, and it eases open when the first decision arrives and closed when the last one is handled or moved, instead of popping in and out. The reader can fold it down to its header, which it does by easing the body's height to nothing instead of removing it, or move decisions to the window, and the window can send them back.
 */
export default function DecisionsDock({ rootTaskId, deliverDecisions }: Props) {
  const presentation = useDecisionsPresentation();
  const collapsed = useDecisionsCollapsed();
  const { entry } = useChecklist(rootTaskId, presentation === 'inline');
  const actions = useMemo(() => checklistActions(rootTaskId), [rootTaskId]);
  const items = entry.snapshot?.items ?? [];
  const waiting = openDecisionCount(items);
  const visible = presentation === 'inline' && waiting > 0;

  function moveToWindow() {
    setDecisionsPresentation('window');
    openChecklistWindow(rootTaskId);
  }

  return (
    <CollapsiblePresence visible={visible} className="decisions-dock-region">
      <section className="decisions-dock" aria-label="Decisions">
        <header
          className="decisions-dock__header"
          onClick={event => { if (isRowRestoreClick(event)) setDecisionsCollapsed(!collapsed); }}
        >
          <h2 className="decisions-dock__title">Decisions</h2>
          <span className="decisions-dock__count">{waiting} waiting</span>
          {!collapsed && <DecisionsNavigator items={items} />}
          <DecisionActions className="decisions-dock__controls">
            {!collapsed && <DecisionsLayoutButton items={items} />}
            <DecisionButton
              tone="neutral"
              icon={<PopOutCircleIcon />}
              label="Show decisions in the checklist window"
              title="move decisions out of the request into the checklist window"
              onClick={moveToWindow}
            />
            <WindowControlButton
              kind="collapse"
              label={collapsed ? 'Show decisions' : 'Hide decisions'}
              className="decisions-dock__collapse"
              collapsed={collapsed}
              pressed={!collapsed}
              onClick={() => setDecisionsCollapsed(!collapsed)}
            />
          </DecisionActions>
        </header>
        <CollapsibleRegion expanded={!collapsed} className="decisions-dock__fold basil-collapsible-region--fade">
          <div className="decisions-dock__body">
            <DecisionsSection items={items} actions={actions} deliver={deliverDecisions} />
          </div>
        </CollapsibleRegion>
      </section>
    </CollapsiblePresence>
  );
}
