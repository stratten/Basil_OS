import { useState, type ReactNode } from 'react'
import { useCollapseShortcut } from '../disclosure/useCollapseShortcut'
import { useSettledExpand } from '../disclosure/useSettledExpand'
import { WindowControlButton } from './WindowControlButton'
import { WindowMoveHandle } from './WindowMoveHandle'

interface BasilWindowChromeProps {
  title: string
  children: ReactNode
  onClose: () => void
  onMinimize: () => void
  onCollapse: () => void
  onExpand: () => void
  /** Opt-in pin. Pinned means the window stays on the desktop it is on and stacks like a normal window; unpinned means it floats and follows the person across every desktop. A window that can be pinned passes both `isPinned` and `onPin`; the pin button is drawn only then. A window that must always be in view, such as the transcription widget, leaves them out. */
  isPinned?: boolean
  onPin?: () => void
}

export function BasilWindowChrome({ title, children, onClose, onMinimize, onCollapse, onExpand, isPinned, onPin }: BasilWindowChromeProps) {
  const [isCollapsed, setIsCollapsed] = useState(false)
  const isContentCollapsed = useSettledExpand(isCollapsed)

  const toggleCollapsed = () => {
    const next = !isCollapsed
    setIsCollapsed(next)
    if (next) {
      onCollapse()
    } else {
      onExpand()
    }
  }

  useCollapseShortcut(toggleCollapsed)

  return (
    <div className="basil-webkit-window-frame">
      <div className="basil-window-surface basil-webkit-window-surface">
        <header className="basil-window-header window-move-host">
          <WindowMoveHandle />
          <div className="basil-window-controls">
            <WindowControlButton kind="close" label="Close window" className="basil-window-control" onClick={onClose} />
            <WindowControlButton kind="minimize" label="Minimize window" className="basil-window-control" onClick={onMinimize} />
            <WindowControlButton
              kind="collapse"
              label={isCollapsed ? 'Expand window' : 'Collapse window'}
              className="basil-window-control"
              collapsed={isCollapsed}
              pressed={isCollapsed}
              shortcutHint="⌘E"
              onClick={toggleCollapsed}
            />
            {onPin && isPinned !== undefined ? (
              <WindowControlButton
                kind="pin"
                label={isPinned ? 'Unpin from this desktop' : 'Pin to this desktop'}
                className="basil-window-control"
                pressed={isPinned}
                onClick={onPin}
              />
            ) : null}
          </div>
          <span className="basil-window-title">{title}</span>
        </header>
        <div
          className={`basil-window-content${isContentCollapsed ? ' is-collapsed' : ''}`}
          aria-hidden={isContentCollapsed}
          {...(isContentCollapsed ? { inert: '' } : {})}
        >
          {children}
        </div>
      </div>
    </div>
  )
}
