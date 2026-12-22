import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { InitMessage, MeetingInfo } from './types';
import {
  dismissMeeting,
  notifyReady,
  registerInitHandler,
  registerMeetingsHandler,
  registerThemeHandler,
  requestResize,
  startMeeting,
} from './services/bridge';
import { applyHostTheme } from './app/themeBootstrap';
import { WindowMoveHandle } from '@shared/windowChrome/WindowMoveHandle';
import { scaleWindowExtent } from '@shared/theme/textScaleExtent';
import { useTextScale } from '@shared/theme/useTextScale';

const PANEL_WIDTH = 340;
const SYSTEM_FONT_FALLBACK = '-apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif';

function toCssFontFamily(rawName: string | null | undefined): string {
  const trimmed = (rawName ?? '').trim();
  if (!trimmed) {
    return SYSTEM_FONT_FALLBACK;
  }
  const base = trimmed
    .replace(
      /-(?:UltraLight|Thin|ExtraLight|Light|Regular|Book|Medium|Semibold|SemiBold|DemiBold|Bold|ExtraBold|Heavy|Black|Italic|Oblique|Condensed|Compressed|Expanded|Extended|Display|Text|MT)$/i,
      ''
    )
    .trim();
  const needsQuotes = /[\s'"]/.test(base);
  const formatted = needsQuotes ? `"${base.replace(/"/g, '\\"')}"` : base;
  return `${formatted}, ${SYSTEM_FONT_FALLBACK}`;
}

function applyInitConfig(config: InitMessage) {
  applyHostTheme(config.theme);
  const root = document.documentElement;
  if (config.theme.processingRgb) root.style.setProperty('--processing-rgb', config.theme.processingRgb);
  root.style.setProperty('--font-family-light', toCssFontFamily(config.fonts.fontFamily));
  root.style.setProperty('--font-family-medium', toCssFontFamily(config.fonts.fontFamilyMedium));
  root.style.setProperty('--font-family-bold', toCssFontFamily(config.fonts.fontFamilyBold));
}

function MeetingCard({ meeting }: { meeting: MeetingInfo }) {
  const title = meeting.displayTitle || 'Meeting/call detected';
  const calendarSource = meeting.calendarName || null;
  const attendees = meeting.calendarAttendees ?? [];
  // `displayTitle` falls back to `appName` when there's no calendar-derived
  // title (e.g. an ad-hoc call with no calendar match), so the badge would
  // otherwise show the exact same string as the title right next to it.
  // Only render the badge when it adds information beyond the title.
  const detectionBadgeLabel = meeting.appName && meeting.appName !== title ? meeting.appName : null;

  // A calendar meeting with no call link has nothing to join, so its card only offers Dismiss. Detected calls and linked meetings can always be joined.
  const canJoin = meeting.calendarEventID === '' || meeting.canJoinMeeting;

  return (
    <section className="meeting-card" aria-label={title} data-prompt-key={meeting.promptKey}>
      <div className="meeting-copy">
        <div className="meeting-title-row">
          <div className="meeting-title" title={title}>{title}</div>
          {detectionBadgeLabel && (
            <span className="meeting-detection-badge" title={`Detected via ${detectionBadgeLabel}`}>
              {detectionBadgeLabel}
            </span>
          )}
        </div>
        {calendarSource && (
          <div className="meeting-detail" title={`Calendar: ${calendarSource}`}>
            Calendar: {calendarSource}
          </div>
        )}
        {attendees.length > 0 && (
          <div className="meeting-attendees-field">
            {attendees.map((name, index) => (
              <span key={`${name}-${index}`} className="meeting-attendee-chip">{name}</span>
            ))}
          </div>
        )}
      </div>

      <div className="meeting-actions">
        {canJoin && (
          <button
            type="button"
            className="meeting-primary-action"
            onClick={() => startMeeting(meeting.promptKey)}
          >
            Join call
          </button>
        )}
        <button
          type="button"
          className="meeting-secondary-action"
          onClick={() => dismissMeeting(meeting.promptKey)}
        >
          Dismiss
        </button>
      </div>
    </section>
  );
}

export function headerLabel(count: number): string {
  return count > 1 ? `${count} meetings/calls detected` : 'Meeting/call detected';
}

export default function App() {
  const [meetings, setMeetings] = useState<MeetingInfo[]>([]);
  const [initialized, setInitialized] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousCountRef = useRef(0);

  const handleInit = useCallback((config: InitMessage) => {
    applyInitConfig(config);
    setInitialized(true);
  }, []);

  useEffect(() => {
    registerInitHandler(handleInit);
    registerThemeHandler((theme, fonts) => applyInitConfig({ theme, fonts }));
    registerMeetingsHandler(setMeetings);
    notifyReady();
  }, [handleInit]);

  // Cards are appended below the ones already showing, and the list scrolls
  // once it reaches its height cap, so bring a newly added card into view.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && meetings.length > previousCountRef.current && previousCountRef.current > 0) {
      list.scrollTop = list.scrollHeight;
    }
    previousCountRef.current = meetings.length;
  }, [meetings]);

  // The attendee chip row wraps at an unpredictable number of lines
  // depending on how many attendees there are and how long their names
  // are, and the number of cards varies, so height can't be derived from
  // fixed per-row constants the way the other mini panels do. `.mini-panel`
  // (below) has no fixed height of its own, so it always sizes to its actual
  // rendered content; measuring it directly after each render is the only
  // accurate way to know how tall the host window needs to be.
  //
  // The width grows with the text size, so the text wraps the same way it does
  // at 100% instead of overflowing the fixed 340px. The window only reaches the
  // new width after the native resize, which changes how much the content
  // wraps, so the observer measures again once the panel has its final width.
  const textScale = useTextScale();
  useLayoutEffect(() => {
    if (!initialized) return;
    const el = panelRef.current;
    if (!el) return;
    const report = () => {
      const contentHeight = Math.ceil(el.getBoundingClientRect().height);
      requestResize(scaleWindowExtent(PANEL_WIDTH, textScale), contentHeight);
    };
    report();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => observer.disconnect();
  }, [initialized, meetings, textScale]);

  return (
    <div className="basil-webkit-window-frame">
      <div className="mini-panel basil-webkit-window-surface" role="region" aria-label={headerLabel(meetings.length)} ref={panelRef}>
        <div className="mini-panel-header window-move-host">
          <WindowMoveHandle />
          <div className="mini-panel-header-title">
            <span className="meeting-status-dot" aria-hidden="true" />
            <span>{headerLabel(meetings.length)}</span>
          </div>
        </div>

        <div className="mini-panel-body">
          {meetings.length === 0 ? (
            <div className="meeting-detail">Preparing meeting prompt...</div>
          ) : (
            <div className="meeting-card-list" ref={listRef}>
              {meetings.map((meeting) => (
                <MeetingCard key={meeting.promptKey} meeting={meeting} />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
