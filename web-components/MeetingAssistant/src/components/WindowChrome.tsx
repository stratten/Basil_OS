import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { closeWindow, minimizeWindow, reportChromeHeight, setWindowPinned } from '../bridge/meetingBridge';
import { WindowControlButton } from '@shared/windowChrome/WindowControlButton';
import { WindowMoveHandle } from '@shared/windowChrome/WindowMoveHandle';
import { WindowPinButton } from '@shared/windowChrome/WindowPinButton';
import { useWindowPin } from '@shared/windowChrome/useWindowPin';

interface WindowChromeProps {
  title: string;
  subtitle?: string;
  titleVariant?: 'callout' | 'body' | 'headline';
  featureIcon?: 'analysis' | 'microphone';
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  isRecording: boolean;
  trailing?: ReactNode;
  collapsedActions?: ReactNode;
  bubble?: ReactNode;
  hideWindowControls?: boolean;
  canCollapse?: boolean;
}

export default function WindowChrome({
  title,
  subtitle,
  titleVariant = 'body',
  featureIcon = 'analysis',
  isCollapsed,
  onToggleCollapse,
  isRecording,
  trailing,
  collapsedActions,
  bubble,
  hideWindowControls = false,
  canCollapse = true,
}: WindowChromeProps) {
  const headerRef = useRef<HTMLDivElement>(null);
  const { isPinned, togglePin } = useWindowPin(setWindowPinned);

  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;

    const publishHeight = () => reportChromeHeight(header.offsetHeight);

    publishHeight();
    window.addEventListener('resize', publishHeight);
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publishHeight);
    resizeObserver?.observe(header);

    return () => {
      window.removeEventListener('resize', publishHeight);
      resizeObserver?.disconnect();
    };
  });

  return (
    <div ref={headerRef} className={`meeting-window-chrome window-move-host${bubble ? ' meeting-window-chrome--with-bubble' : ''}${isCollapsed ? ' meeting-window-chrome--collapsed' : ''}`} data-drag-handle="true">
      <WindowMoveHandle />
      {(!hideWindowControls || canCollapse) && (
        <div className="meeting-window-chrome-actions">
          {!hideWindowControls && (
            <>
              <WindowControlButton kind="close" label="Close" className="meeting-chrome-button" onClick={closeWindow} />
              <WindowControlButton kind="minimize" label="Minimize" className="meeting-chrome-button" onClick={minimizeWindow} />
            </>
          )}
          {canCollapse && (
            <WindowControlButton
              kind="collapse"
              label={isCollapsed ? 'Expand' : 'Collapse'}
              className="meeting-chrome-button"
              collapsed={isCollapsed}
              pressed={isCollapsed}
              onClick={onToggleCollapse}
            />
          )}
          {/* Not drawn while collapsed: the compact header has no room for a fourth button beside Pause, End, and the bubble. The window keeps whatever it was when collapsed, and the pin returns on expand. */}
          {!hideWindowControls && !isCollapsed && <WindowPinButton isPinned={isPinned} onToggle={togglePin} className="meeting-chrome-button" />}
        </div>
      )}
      {featureIcon === 'microphone' ? (
        <svg className="meeting-window-feature-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
          <circle cx="10" cy="10" r="8" />
          <rect x="7.8" y="4.8" width="4.4" height="7.2" rx="2.2" />
          <path d="M5.8 9.5a4.2 4.2 0 0 0 8.4 0M10 13.7v2.1M7.8 15.8h4.4" strokeLinecap="round" />
        </svg>
      ) : (
        <svg className="meeting-window-feature-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
          <circle cx="10" cy="10" r="8" />
          <path d="M10 5.5v9M7.4 8.2v3.6M12.6 8.2v3.6" strokeLinecap="round" />
        </svg>
      )}
      <div className="meeting-window-chrome-status">
        <span className={`meeting-window-chrome-title meeting-window-chrome-title--${titleVariant}`}>{title}</span>
        <span className={`meeting-window-chrome-subtitle${isRecording ? ' is-recording' : ''}${subtitle ? '' : ' is-empty'}`}>
          {subtitle || '\u00A0'}
        </span>
      </div>
      {!isCollapsed && trailing}
      {isCollapsed && collapsedActions}
      {bubble && (
        <div className="meeting-window-status-bubble" aria-hidden="true">
          {bubble}
        </div>
      )}
    </div>
  );
}
