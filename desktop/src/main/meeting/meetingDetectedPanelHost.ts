import type { WindowManager } from '../windows/windowManager';
import type { DetectedMeetingInfo } from './meetingCoordinator';

const WINDOW_ID = 'meetingDetected';
/** `WebKitWindowChromeAppearance.frameInset`. */
const CHROME_INSET = 4;
const SCREEN_PADDING = 16;
const FADE_MS = 180;

/** `DetectedMeetingInfo`, decoded from a `meeting_detected` payload. */
export interface DetectedMeeting {
  promptKey: string;
  appName: string;
  bundleId: string;
  pid: number | null;
  mode: string;
  calendarTitle: string | null;
  calendarName: string | null;
  calendarAttendees: string[];
  calendarJoinUrl: string | null;
  calendarHasCallInfo: boolean;
  calendarEventId: string | null;
  windowTitle: string | null;
}

const nonEmpty = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);

/** `DetectedMeetingInfo.init?(json:)`. */
export function decodeDetectedMeeting(json: Record<string, unknown>): DetectedMeeting | null {
  const meeting = json.meeting;
  if (!meeting || typeof meeting !== 'object' || Array.isArray(meeting)) return null;
  const raw = meeting as Record<string, unknown>;
  if (typeof raw.app_name !== 'string') return null;
  const bundleId = typeof raw.bundle_id === 'string' ? raw.bundle_id : '';
  const calendarEventId = nonEmpty(raw.calendar_event_id);
  let calendarJoinUrl: string | null = null;
  if (typeof raw.calendar_join_url === 'string') {
    try {
      calendarJoinUrl = new URL(raw.calendar_join_url).toString();
    } catch {
      calendarJoinUrl = null;
    }
  }
  return {
    promptKey: nonEmpty(raw.prompt_key) ?? calendarEventId ?? `audio:${bundleId}`,
    appName: raw.app_name,
    bundleId,
    pid: typeof raw.pid === 'number' && Number.isInteger(raw.pid) ? raw.pid : null,
    mode: typeof raw.mode === 'string' ? raw.mode : 'prompt',
    calendarTitle: nonEmpty(raw.calendar_title),
    calendarName: nonEmpty(raw.calendar_name),
    calendarAttendees: Array.isArray(raw.calendar_attendees) ? raw.calendar_attendees.filter((value): value is string => typeof value === 'string') : [],
    calendarJoinUrl,
    calendarHasCallInfo: raw.calendar_has_call_info === true,
    calendarEventId,
    windowTitle: nonEmpty(raw.window_title),
  };
}

/** `displayTitle`: the calendar event, else the cleaned window title, else the app. */
export function detectedMeetingTitle(meeting: DetectedMeeting): string {
  return meeting.calendarTitle || meeting.windowTitle || meeting.appName;
}

/** `filledIn(from:)`: a calendar and an audio prompt for one meeting share a card, and the later one keeps the detail the earlier carried. */
export function fillDetectedMeeting(meeting: DetectedMeeting, earlier: DetectedMeeting): DetectedMeeting {
  return {
    ...meeting,
    calendarTitle: meeting.calendarTitle ?? earlier.calendarTitle,
    calendarName: meeting.calendarName ?? earlier.calendarName,
    calendarAttendees: meeting.calendarAttendees.length > 0 ? meeting.calendarAttendees : earlier.calendarAttendees,
    calendarJoinUrl: meeting.calendarJoinUrl ?? earlier.calendarJoinUrl,
    calendarHasCallInfo: meeting.calendarHasCallInfo || earlier.calendarHasCallInfo,
    calendarEventId: meeting.calendarEventId ?? earlier.calendarEventId,
    windowTitle: meeting.windowTitle ?? earlier.windowTitle,
  };
}

/** `meetingPayload(for:)`. */
export function detectedMeetingPayload(meeting: DetectedMeeting): Record<string, unknown> {
  return {
    promptKey: meeting.promptKey,
    appName: meeting.appName,
    bundleID: meeting.bundleId,
    mode: meeting.mode,
    displayTitle: detectedMeetingTitle(meeting),
    calendarTitle: meeting.calendarTitle ?? '',
    calendarName: meeting.calendarName ?? '',
    calendarAttendees: meeting.calendarAttendees,
    calendarJoinURL: meeting.calendarJoinUrl ?? '',
    calendarHasCallInfo: meeting.calendarHasCallInfo,
    calendarEventID: meeting.calendarEventId ?? '',
    canJoinMeeting: meeting.calendarJoinUrl !== null,
  };
}

export interface MeetingDetectionTarget {
  readonly shouldSuppressDetectedMeetingPrompt: boolean;
  adoptDetectedMeetingAudioSource(bundleId: string): boolean;
  reserveDetectedMeetingLaunch(): boolean;
  showAndStart(meeting: DetectedMeetingInfo): void;
  showWithCalendarContext(meeting: DetectedMeetingInfo): void;
  finalizeForEndedMeeting(bundleId: string): boolean;
  beginAutoEndCountdown(bundleId: string, deadlineEpochMs: number, totalSeconds: number): void;
  endAutoEndCountdown(bundleId: string): void;
}

export interface MeetingDetectedPanelDeps {
  windowManager: WindowManager;
  meetings: MeetingDetectionTarget;
  postJson(routePath: string, body: unknown): Promise<unknown>;
  openExternalUrl(url: string): void;
  activateApp(): void;
  getTheme(): unknown;
  getFonts(): unknown;
  cursorWorkArea(): { x: number; y: number; width: number; height: number };
}

/**
 * Port of `MeetingDetectedMiniPanelWindowController`, its web view, and `AppDelegate.handleMeetingDetectedWSEvent`: one card per detected meeting, and the joins, dismissals and automatic ends the backend's detection loop asks for.
 */
export class MeetingDetectedPanelHost {
  private meetings: DetectedMeeting[] = [];
  private reactReady = false;
  private hasSentInit = false;
  private fadeTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: MeetingDetectedPanelDeps) {
    deps.windowManager.onPresentationClosed((windowId) => {
      if (windowId !== WINDOW_ID) return;
      this.reactReady = false;
      this.hasSentInit = false;
    });
  }

  /** The prompts on screen, oldest first. */
  get visibleMeetings(): readonly DetectedMeeting[] {
    return this.meetings;
  }

  /** Returns true for the detection loop's events. */
  handleBackendEvent(eventType: string, json: Record<string, unknown>): boolean {
    const bundleId = typeof json.bundle_id === 'string' ? json.bundle_id : '';
    switch (eventType) {
      case 'meeting_detected': {
        const meeting = decodeDetectedMeeting(json);
        if (!meeting) return true;
        if (this.deps.meetings.shouldSuppressDetectedMeetingPrompt) {
          // The call a calendar launch just joined shows up here as an audio detection; tie it to that recording so it can end automatically.
          if (meeting.calendarEventId === null) {
            this.deps.meetings.adoptDetectedMeetingAudioSource(meeting.bundleId);
            return true;
          }
          // A calendar prompt is a different meeting starting while this one is recorded. It is always shown as a card, even in auto-start mode, because a second recording cannot be started to join it.
          this.present(meeting);
          return true;
        }
        // A calendar meeting with no call link has nothing to start automatically, so it is always shown as a card.
        const nothingToJoin = meeting.calendarEventId !== null && meeting.calendarJoinUrl === null;
        if (meeting.mode === 'auto_start' && !nothingToJoin) this.launch(meeting);
        else this.present(meeting);
        return true;
      }
      case 'meeting_ended':
        if (bundleId) this.deps.meetings.finalizeForEndedMeeting(bundleId);
        return true;
      case 'meeting_ending': {
        const endsAt = typeof json.ends_at === 'number' ? json.ends_at : NaN;
        const totalSeconds = typeof json.seconds_until_end === 'number' ? json.seconds_until_end : NaN;
        if (bundleId && Number.isFinite(endsAt) && Number.isFinite(totalSeconds)) {
          this.deps.meetings.beginAutoEndCountdown(bundleId, endsAt * 1000, totalSeconds);
        }
        return true;
      }
      case 'meeting_end_canceled':
        if (bundleId) this.deps.meetings.endAutoEndCountdown(bundleId);
        return true;
      case 'meeting_prompt_expired': {
        const promptKey = nonEmpty(json.prompt_key) ?? nonEmpty(json.calendar_event_id) ?? '';
        if (promptKey && this.meetings.some((meeting) => meeting.promptKey === promptKey)) this.removeCard(promptKey);
        return true;
      }
      default:
        return false;
    }
  }

  /** `present(meeting:)`: a new card below the others, or the same meeting's card updated in place. */
  present(meeting: DetectedMeeting): void {
    const index = this.meetings.findIndex((existing) => existing.promptKey === meeting.promptKey);
    if (index >= 0) this.meetings[index] = fillDetectedMeeting(meeting, this.meetings[index]);
    else this.meetings.push(meeting);
    const existing = this.deps.windowManager.getRecord(WINDOW_ID);
    const win = existing && !existing.browserWindow.isDestroyed() ? existing.browserWindow : this.deps.windowManager.openOrFocus(WINDOW_ID).browserWindow;
    this.sendMeetings();
    if (this.fadeTimer) {
      clearInterval(this.fadeTimer);
      this.fadeTimer = null;
      win.setOpacity(1);
    }
    if (!existing || !win.isVisible()) {
      this.positionBottomRight();
      this.fade(win, 0, 1);
      win.showInactive();
    }
  }

  /** `hideForActiveRecording`: a recording started somewhere, so the audio-call prompts go away without being suppressed. Calendar prompts stay, since they are for other meetings that still need to be joined. */
  hideForActiveRecording(): void {
    const calendarCards = this.meetings.filter((meeting) => meeting.calendarEventId !== null);
    if (calendarCards.length === 0) {
      this.hide(false);
      return;
    }
    if (calendarCards.length === this.meetings.length) return;
    this.meetings = calendarCards;
    this.sendMeetings();
  }

  /** Returns true when the message came from the panel page. */
  handleIntent(body: Record<string, unknown>): boolean {
    const promptKey = typeof body.promptKey === 'string' ? body.promptKey : '';
    switch (body.type) {
      case 'reactReady':
        this.reactReady = true;
        if (!this.hasSentInit) {
          this.hasSentInit = true;
          this.deps.windowManager.callWindowGlobal(WINDOW_ID, 'window.basilMeetingDetectedPanel.onInit', [
            { theme: this.deps.getTheme(), fonts: this.deps.getFonts() },
          ]);
        }
        this.sendMeetings();
        return true;
      case 'startMeeting': {
        // The card comes off before the launch, so it cannot linger over the browser and Notetaker activation.
        const meeting = promptKey ? this.removeCard(promptKey) : null;
        if (meeting) this.launch(meeting);
        return true;
      }
      case 'dismissMeeting': {
        const meeting = promptKey ? this.removeCard(promptKey) : null;
        if (meeting) void this.suppress(meeting, false);
        return true;
      }
      case 'requestResize':
        if (typeof body.width === 'number' && typeof body.height === 'number') this.resize(body.width, body.height);
        return true;
      default:
        return false;
    }
  }

  refreshAppearance(): void {
    this.deps.windowManager.callWindowGlobal(WINDOW_ID, 'window.basilMeetingDetectedPanel.onThemeChanged', [this.deps.getTheme(), this.deps.getFonts()]);
  }

  /** `launchDetectedMeeting`: tell the backend, open the call's link, and start the Notetaker armed with the meeting. */
  private launch(meeting: DetectedMeeting): void {
    if (meeting.calendarEventId !== null && meeting.calendarJoinUrl === null) {
      // A calendar meeting with no call link has nothing to join, so the card can only be dismissed.
      void this.suppress(meeting, false);
      return;
    }
    if (!this.deps.meetings.reserveDetectedMeetingLaunch()) {
      // Another meeting is already being recorded or launched, so no second recording is started. Joining a calendar meeting from its card still opens the call's link, and the recording in progress is left alone.
      if (meeting.calendarEventId !== null) {
        void this.suppress(meeting, true);
        if (meeting.calendarJoinUrl) this.deps.openExternalUrl(meeting.calendarJoinUrl);
      }
      return;
    }
    void this.suppress(meeting, true);
    if (meeting.calendarJoinUrl) this.deps.openExternalUrl(meeting.calendarJoinUrl);
    const info: DetectedMeetingInfo = {
      bundleId: meeting.bundleId,
      pid: meeting.pid,
      calendarTitle: meeting.calendarTitle,
      calendarAttendees: meeting.calendarAttendees,
    };
    // `showLiveTranscriptionWindow(armWith:)`: a calendar join with no meeting app yet waits for the call's app to appear.
    if (meeting.bundleId === '' && meeting.calendarJoinUrl !== null) this.deps.meetings.showWithCalendarContext(info);
    else this.deps.meetings.showAndStart(info);
    this.deps.activateApp();
  }

  /** `suppressDetectedMeetingPrompt`: the backend stops prompting for this meeting. */
  private async suppress(meeting: DetectedMeeting, joined: boolean): Promise<void> {
    try {
      await this.deps.postJson('/meeting-detection/prompt/dismiss', { prompt_key: meeting.promptKey, joined });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error(`[MeetingDetectedMiniPanel] Failed to dismiss prompt ${meeting.promptKey}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private removeCard(promptKey: string): DetectedMeeting | null {
    const index = this.meetings.findIndex((meeting) => meeting.promptKey === promptKey);
    if (index < 0) return null;
    const [removed] = this.meetings.splice(index, 1);
    if (this.meetings.length === 0) this.hide(true);
    else this.sendMeetings();
    return removed;
  }

  private hide(immediate: boolean): void {
    this.meetings = [];
    const win = this.panelWindow();
    if (!win || !win.isVisible()) return;
    if (immediate) {
      win.setOpacity(0);
      win.hide();
      return;
    }
    this.fade(win, 1, 0, () => win.hide());
  }

  private sendMeetings(): void {
    if (!this.reactReady) return;
    this.deps.windowManager.callWindowGlobal(WINDOW_ID, 'window.basilMeetingDetectedPanel.onMeetingsChanged', [this.meetings.map(detectedMeetingPayload)]);
  }

  /** `resize(to:)`: the content plus the chrome inset, kept on screen, growing from the bottom-right corner. */
  private resize(contentWidth: number, contentHeight: number): void {
    const win = this.panelWindow();
    if (!win) return;
    const current = win.getBounds();
    const area = this.deps.cursorWorkArea();
    const width = Math.round(contentWidth + CHROME_INSET * 2);
    const height = Math.round(Math.min(contentHeight + CHROME_INSET * 2, area.height - 32));
    win.setMinimumSize(1, 1);
    win.setBounds({ x: current.x + current.width - width, y: current.y + current.height - height, width, height }, false);
  }

  private positionBottomRight(): void {
    const win = this.panelWindow();
    if (!win) return;
    const area = this.deps.cursorWorkArea();
    const [width, height] = win.getSize();
    win.setPosition(Math.round(area.x + area.width - width - SCREEN_PADDING), Math.round(area.y + area.height - height - SCREEN_PADDING));
  }

  private fade(win: Electron.BrowserWindow, from: number, to: number, done?: () => void): void {
    if (this.fadeTimer) clearInterval(this.fadeTimer);
    const steps = 9;
    let step = 0;
    win.setOpacity(from);
    this.fadeTimer = setInterval(() => {
      step += 1;
      if (win.isDestroyed()) {
        if (this.fadeTimer) clearInterval(this.fadeTimer);
        this.fadeTimer = null;
        return;
      }
      win.setOpacity(from + ((to - from) * step) / steps);
      if (step >= steps) {
        if (this.fadeTimer) clearInterval(this.fadeTimer);
        this.fadeTimer = null;
        done?.();
      }
    }, FADE_MS / steps);
  }

  private panelWindow(): Electron.BrowserWindow | null {
    const record = this.deps.windowManager.getRecord(WINDOW_ID);
    return record && !record.browserWindow.isDestroyed() ? record.browserWindow : null;
  }
}
