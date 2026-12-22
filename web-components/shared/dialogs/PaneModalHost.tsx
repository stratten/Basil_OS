import { useState, type ReactNode } from 'react'
import { ModalHostContext } from './ModalHostContext'
import { usePaneModalCover } from './usePaneModalCover'

interface PaneModalHostProps {
  /** The class that lays this host out in its window. The host must be positioned and must not scroll (see `.basil-pane-modal-host`), so a scrolling pane goes inside it. */
  className: string
  children: ReactNode
}

/**
 * A pane that shared Basil modals are drawn into: the modal's dimmed backdrop fills this pane and nothing else, the pane's own content is blurred while a modal is open, and a sidebar or title bar beside it stays sharp and usable (see `ModalHostContext` and `usePaneModalCover`).
 * The host element is state held here, not in the window component, so the pane mounting does not render the whole window a second time: `children` are the same elements as before, and only the components that read the context update.
 */
export function PaneModalHost({ className, children }: PaneModalHostProps) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  usePaneModalCover(host)
  return (
    <div className={`basil-pane-modal-host ${className}`} ref={setHost}>
      <ModalHostContext.Provider value={host}>{children}</ModalHostContext.Provider>
    </div>
  )
}
