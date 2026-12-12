import type { ReactNode } from 'react';
import { WindowControlButton } from '@shared/windowChrome/WindowControlButton';
import { WindowMoveHandle } from '@shared/windowChrome/WindowMoveHandle';

interface Props {
  /** Backs out of quitting. The close control is the only window control, because the window is a question that must be answered or dismissed, so it cannot be minimized or collapsed. */
  onClose: () => void;
  /** True while the person's answer is being saved, so the window cannot be dismissed halfway. */
  closeDisabled?: boolean;
  children: ReactNode;
}

/** The window every Basil web window is drawn in: the shared frame with its rounded, stroked border, and the shared header with the move handle, the close control at the left, and the title. The native side makes the window transparent and lays a drag strip over the header. */
export default function QuitWindowFrame({ onClose, closeDisabled = false, children }: Props) {
  return (
    <div className="basil-webkit-window-frame">
      <div className="quit-jobs-window basil-window-surface basil-webkit-window-surface">
        <header className="basil-window-header window-move-host">
          <WindowMoveHandle />
          <div className="basil-window-controls">
            <WindowControlButton
              kind="close"
              label="Cancel and keep Basil open"
              className="basil-window-control"
              disabled={closeDisabled}
              onClick={onClose}
            />
          </div>
          <span className="basil-window-title">Quit Basil</span>
        </header>
        {children}
      </div>
    </div>
  );
}
