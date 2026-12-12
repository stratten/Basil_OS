import { useMemo, useState } from 'react';
import { WindowControlButton } from '@shared/windowChrome/WindowControlButton';
import { WindowMoveHandle } from '@shared/windowChrome/WindowMoveHandle';
import { WindowPinButton } from '@shared/windowChrome/WindowPinButton';
import { useWindowPin } from '@shared/windowChrome/useWindowPin';
import { useCollapseShortcut } from '@shared/disclosure/useCollapseShortcut';
import { useSettledExpand } from '@shared/disclosure/useSettledExpand';
import type { AgentTaskOriginNavigationPayload, BasilBoardTab } from '../contracts';
import { requestWindowClose, requestWindowCollapse, requestWindowExpand, requestWindowMinimize, requestWindowPinned } from '../services/bridge';
import { resolveTabRenderer } from './TabRegistry';

interface DetachedCapabilityShellProps {
  tabs: BasilBoardTab[];
  detachedTabId: string;
  originNavigation?: AgentTaskOriginNavigationPayload;
}

export default function DetachedCapabilityShell({
  tabs,
  detachedTabId,
  originNavigation,
}: DetachedCapabilityShellProps) {
  const tab = useMemo(() => tabs.find((candidate) => candidate.id === detachedTabId), [tabs, detachedTabId]);
  const renderer = tab ? resolveTabRenderer(tab) : null;
  const [isCollapsed, setIsCollapsed] = useState(false);
  const isContentCollapsed = useSettledExpand(isCollapsed);
  const { isPinned, togglePin } = useWindowPin(requestWindowPinned);

  const toggleCollapsed = () => {
    const next = !isCollapsed;
    setIsCollapsed(next);
    if (next) {
      requestWindowCollapse();
    } else {
      requestWindowExpand();
    }
  };

  useCollapseShortcut(toggleCollapsed);

  return (
    <div className="basil-webkit-window-frame">
      <div className={`basil-board-root basil-board-detached-shell basil-webkit-window-surface${isContentCollapsed ? ' is-collapsed' : ''}`}>
      <header className="basil-board-detached-header window-move-host">
        <WindowMoveHandle />
        <div className="basil-board-window-controls">
          <WindowControlButton kind="close" label="Close" className="basil-board-window-control" onClick={requestWindowClose} />
          <WindowControlButton kind="minimize" label="Minimize" className="basil-board-window-control" onClick={requestWindowMinimize} />
          <WindowControlButton
            kind="collapse"
            label={isCollapsed ? 'Expand' : 'Collapse'}
            className="basil-board-window-control"
            collapsed={isCollapsed}
            pressed={isCollapsed}
            onClick={toggleCollapsed}
          />
          {/* Not drawn while collapsed: the compact header has no room for a fourth button. The window keeps its pin while collapsed, and the button returns on expand. */}
          {!isCollapsed && <WindowPinButton isPinned={isPinned} onToggle={togglePin} className="basil-board-window-control" />}
        </div>
        <span className="basil-board-detached-title">{tab?.title ?? 'Basil'}</span>
      </header>
      <main className={`basil-board-content${isContentCollapsed ? ' is-collapsed' : ''}`} aria-hidden={isContentCollapsed} inert={isContentCollapsed ? '' : undefined}>
        {!tab || !renderer ? (
          <div className="home-unavailable-state">This capability is unavailable.</div>
        ) : (
          renderer({ tab, originNavigation })
        )}
      </main>
    </div>
    </div>
  );
}
