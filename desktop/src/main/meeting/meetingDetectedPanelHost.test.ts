import { describe, expect, it, vi } from 'vitest';
import type { WindowManager } from '../windows/windowManager';
import {
  decodeDetectedMeeting,
  detectedMeetingPayload,
  MeetingDetectedPanelHost,
  type MeetingDetectionTarget,
} from './meetingDetectedPanelHost';

function makeWindow() {
  let visible = false;
  return {
    isDestroyed: () => false,
    isVisible: () => visible,
    showInactive: vi.fn(() => {
      visible = true;
    }),
    hide: vi.fn(() => {
      visible = false;
    }),
    setOpacity: vi.fn(),
    getSize: () => [348, 140],
    getBounds: () => ({ x: 1000, y: 700, width: 348, height: 140 }),
    setBounds: vi.fn(),
    setPosition: vi.fn(),
    setMinimumSize: vi.fn(),
  };
}

function makeHost() {
  const win = makeWindow();
  let open = false;
  const calls: Array<[string, unknown[]]> = [];
  const windowManager = {
    getRecord: () => (open ? { browserWindow: win } : undefined),
    openOrFocus: vi.fn(() => {
      open = true;
      return { browserWindow: win };
    }),
    callWindowGlobal: (_id: string, global: string, args: unknown[]) => calls.push([global, args]),
    onPresentationClosed: vi.fn(),
  };
  let suppress = false;
  const meetings: MeetingDetectionTarget = {
    get shouldSuppressDetectedMeetingPrompt() {
      return suppress;
    },
    adoptDetectedMeetingAudioSource: vi.fn(() => true),
    reserveDetectedMeetingLaunch: vi.fn(() => {
      if (suppress) return false;
      suppress = true;
      return true;
    }),
    showAndStart: vi.fn(),
    showWithCalendarContext: vi.fn(),
    finalizeForEndedMeeting: vi.fn(() => true),
    beginAutoEndCountdown: vi.fn(),
    endAutoEndCountdown: vi.fn(),
  };
  const postJson = vi.fn(async () => ({}));
  const openExternalUrl = vi.fn();
  const host = new MeetingDetectedPanelHost({
    windowManager: windowManager as unknown as WindowManager,
    meetings,
    postJson,
    openExternalUrl,
    activateApp: vi.fn(),
    getTheme: () => ({ processingRgb: '1, 2, 3' }),
    getFonts: () => ({}),
    cursorWorkArea: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
  });
  return { host, win, calls, meetings, postJson, openExternalUrl, setSuppressed: (value: boolean) => (suppress = value) };
}

const detected = (meeting: Record<string, unknown>) => ({ event_type: 'meeting_detected', meeting: { app_name: 'Zoom', bundle_id: 'us.zoom.xos', ...meeting } });

describe('decodeDetectedMeeting', () => {
  it('decodes the payload, falls back for the prompt key, and drops malformed fields', () => {
    expect(decodeDetectedMeeting({})).toBeNull();
    expect(decodeDetectedMeeting({ meeting: { bundle_id: 'x' } })).toBeNull();
    const audio = decodeDetectedMeeting(detected({ pid: 42, calendar_title: '', calendar_join_url: 'not a url' }))!;
    expect(audio).toMatchObject({ promptKey: 'audio:us.zoom.xos', pid: 42, mode: 'prompt', calendarTitle: null, calendarJoinUrl: null });
    const calendar = decodeDetectedMeeting(detected({ bundle_id: '', calendar_event_id: 'ev1', calendar_title: 'Standup', calendar_join_url: 'https://meet.example/abc', calendar_attendees: ['a', 3] }))!;
    expect(calendar.promptKey).toBe('ev1');
    expect(detectedMeetingPayload(calendar)).toMatchObject({ displayTitle: 'Standup', calendarAttendees: ['a'], canJoinMeeting: true, bundleID: '' });
    expect(detectedMeetingPayload(decodeDetectedMeeting(detected({ window_title: 'Google Meet' }))!).displayTitle).toBe('Google Meet');
  });
});

describe('MeetingDetectedPanelHost', () => {
  it('stacks cards, merges a repeat prompt into its card, and sends the list once the page is ready', () => {
    const { host, win, calls } = makeHost();
    host.handleBackendEvent('meeting_detected', detected({ prompt_key: 'k1', calendar_title: 'Standup' }));
    expect(win.showInactive).toHaveBeenCalledTimes(1);
    expect(win.setPosition).toHaveBeenCalledWith(1076, 744);
    host.handleBackendEvent('meeting_detected', detected({ prompt_key: 'k1' }));
    host.handleBackendEvent('meeting_detected', detected({ prompt_key: 'k2', app_name: 'Teams' }));
    expect(calls).toHaveLength(0);
    host.handleIntent({ type: 'reactReady' });
    expect(calls[0][0]).toBe('window.basilMeetingDetectedPanel.onInit');
    const list = calls[1][1][0] as Array<Record<string, unknown>>;
    expect(list.map((card) => card.promptKey)).toEqual(['k1', 'k2']);
    expect(list[0].displayTitle).toBe('Standup');
  });

  it('dismisses a card through the backend and closes the panel with the last one', async () => {
    const { host, win, postJson } = makeHost();
    host.handleBackendEvent('meeting_detected', detected({ prompt_key: 'k1' }));
    host.handleIntent({ type: 'dismissMeeting', promptKey: 'k1' });
    expect(postJson).toHaveBeenCalledWith('/meeting-detection/prompt/dismiss', { prompt_key: 'k1', joined: false });
    expect(win.hide).toHaveBeenCalled();
    expect(host.visibleMeetings).toHaveLength(0);
  });

  it('joins a calendar meeting by opening its link and recording with calendar context, and refuses a second launch', () => {
    const { host, meetings, postJson, openExternalUrl } = makeHost();
    host.handleBackendEvent('meeting_detected', detected({ bundle_id: '', prompt_key: 'ev1', calendar_join_url: 'https://meet.example/abc' }));
    host.handleIntent({ type: 'startMeeting', promptKey: 'ev1' });
    expect(postJson).toHaveBeenCalledWith('/meeting-detection/prompt/dismiss', { prompt_key: 'ev1', joined: true });
    expect(openExternalUrl).toHaveBeenCalledWith('https://meet.example/abc');
    expect(meetings.showWithCalendarContext).toHaveBeenCalledTimes(1);
    host.handleBackendEvent('meeting_detected', detected({ mode: 'auto_start' }));
    expect(meetings.showAndStart).not.toHaveBeenCalled();
    expect(meetings.adoptDetectedMeetingAudioSource).toHaveBeenCalledWith('us.zoom.xos');
  });

  it('still shows a calendar prompt while a recording is running, even in auto-start mode, and drops audio detections', () => {
    const { host, win, meetings, setSuppressed } = makeHost();
    setSuppressed(true);
    host.handleBackendEvent('meeting_detected', detected({ bundle_id: '', prompt_key: 'ev2@1', calendar_event_id: 'ev2@1', calendar_title: 'Access Test', mode: 'auto_start' }));
    expect(host.visibleMeetings.map((meeting) => meeting.promptKey)).toEqual(['ev2@1']);
    expect(win.showInactive).toHaveBeenCalledTimes(1);
    expect(meetings.showAndStart).not.toHaveBeenCalled();
    host.handleBackendEvent('meeting_detected', detected({ prompt_key: 'audio:us.zoom.xos' }));
    expect(host.visibleMeetings.map((meeting) => meeting.promptKey)).toEqual(['ev2@1']);
    expect(meetings.adoptDetectedMeetingAudioSource).toHaveBeenCalledWith('us.zoom.xos');
  });

  it('opens a calendar meeting link from its card during a recording without starting a second recording', () => {
    const { host, meetings, postJson, openExternalUrl, setSuppressed } = makeHost();
    setSuppressed(true);
    host.handleBackendEvent('meeting_detected', detected({ bundle_id: '', prompt_key: 'ev2@1', calendar_event_id: 'ev2@1', calendar_join_url: 'https://meet.example/next' }));
    host.handleIntent({ type: 'startMeeting', promptKey: 'ev2@1' });
    expect(openExternalUrl).toHaveBeenCalledWith('https://meet.example/next');
    expect(postJson).toHaveBeenCalledWith('/meeting-detection/prompt/dismiss', { prompt_key: 'ev2@1', joined: true });
    expect(meetings.showWithCalendarContext).not.toHaveBeenCalled();
    expect(meetings.showAndStart).not.toHaveBeenCalled();
    expect(host.visibleMeetings).toHaveLength(0);
  });

  it('keeps calendar cards but drops audio cards when a recording starts, and removes a withdrawn calendar card', () => {
    const { host } = makeHost();
    host.handleBackendEvent('meeting_detected', detected({ prompt_key: 'audio:us.zoom.xos' }));
    host.handleBackendEvent('meeting_detected', detected({ bundle_id: '', prompt_key: 'ev3@1', calendar_event_id: 'ev3@1' }));
    host.hideForActiveRecording();
    expect(host.visibleMeetings.map((meeting) => meeting.promptKey)).toEqual(['ev3@1']);
    host.handleBackendEvent('meeting_prompt_expired', { calendar_event_id: 'ev3@1', prompt_key: 'ev3@1', reason: 'withdrawn' });
    expect(host.visibleMeetings).toHaveLength(0);
  });

  it('shows a calendar meeting with no call link as a card even in auto-start mode, and a stray launch only dismisses it', () => {
    const { host, meetings, postJson, openExternalUrl } = makeHost();
    host.handleBackendEvent('meeting_detected', detected({ bundle_id: '', prompt_key: 'ev4@1', calendar_event_id: 'ev4@1', calendar_title: 'In person', mode: 'auto_start' }));
    expect(host.visibleMeetings.map((meeting) => meeting.promptKey)).toEqual(['ev4@1']);
    expect(detectedMeetingPayload(host.visibleMeetings[0])).toMatchObject({ canJoinMeeting: false, calendarEventID: 'ev4@1' });
    host.handleIntent({ type: 'startMeeting', promptKey: 'ev4@1' });
    expect(postJson).toHaveBeenCalledWith('/meeting-detection/prompt/dismiss', { prompt_key: 'ev4@1', joined: false });
    expect(meetings.reserveDetectedMeetingLaunch).not.toHaveBeenCalled();
    expect(meetings.showAndStart).not.toHaveBeenCalled();
    expect(openExternalUrl).not.toHaveBeenCalled();
  });

  it('auto-starts without a card and routes the end, countdown and expiry events', () => {
    const { host, win, meetings } = makeHost();
    host.handleBackendEvent('meeting_detected', detected({ mode: 'auto_start', pid: 7 }));
    expect(win.showInactive).not.toHaveBeenCalled();
    expect(meetings.showAndStart).toHaveBeenCalledWith({ bundleId: 'us.zoom.xos', pid: 7, calendarTitle: null, calendarAttendees: [] });
    host.handleBackendEvent('meeting_ending', { bundle_id: 'us.zoom.xos', ends_at: 1700000000, seconds_until_end: 30 });
    expect(meetings.beginAutoEndCountdown).toHaveBeenCalledWith('us.zoom.xos', 1700000000000, 30);
    host.handleBackendEvent('meeting_end_canceled', { bundle_id: 'us.zoom.xos' });
    expect(meetings.endAutoEndCountdown).toHaveBeenCalledWith('us.zoom.xos');
    host.handleBackendEvent('meeting_ended', { bundle_id: 'us.zoom.xos' });
    expect(meetings.finalizeForEndedMeeting).toHaveBeenCalledWith('us.zoom.xos');
    expect(host.handleBackendEvent('meeting_ended', {})).toBe(true);
    expect(host.handleBackendEvent('agent_task_started', {})).toBe(false);
  });

  it('drops an expired prompt and hides every card when a recording starts, without suppressing them', () => {
    const { host, postJson, setSuppressed } = makeHost();
    setSuppressed(false);
    host.handleBackendEvent('meeting_detected', detected({ prompt_key: 'k1' }));
    host.handleBackendEvent('meeting_detected', detected({ prompt_key: 'k2' }));
    host.handleBackendEvent('meeting_prompt_expired', { calendar_event_id: 'k1' });
    expect(host.visibleMeetings.map((meeting) => meeting.promptKey)).toEqual(['k2']);
    host.hideForActiveRecording();
    expect(host.visibleMeetings).toHaveLength(0);
    expect(postJson).not.toHaveBeenCalled();
  });
});
