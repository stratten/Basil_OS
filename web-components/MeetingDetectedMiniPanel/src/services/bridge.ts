import { createSwiftBridge, missingHandlerLogger } from '@shared/swiftBridge';
import type { FontConfig, InitMessage, MeetingInfo, SwiftMessage, ThemeConfig } from '../types';

declare global {
  interface Window {
    basilMeetingDetectedPanel?: {
      onInit: (config: InitMessage) => void;
      onThemeChanged: (theme: ThemeConfig, fonts: FontConfig) => void;
      onMeetingsChanged: (meetings: MeetingInfo[]) => void;
    };
  }
}

let initCallback: ((config: InitMessage) => void) | null = null;
let themeCallback: ((theme: ThemeConfig, fonts: FontConfig) => void) | null = null;
let meetingsCallback: ((meetings: MeetingInfo[]) => void) | null = null;

let pendingInit: InitMessage | null = null;
let pendingMeetings: MeetingInfo[] | null = null;

export function registerInitHandler(cb: (config: InitMessage) => void) {
  initCallback = cb;
  if (pendingInit) {
    cb(pendingInit);
    pendingInit = null;
  }
}

export function registerThemeHandler(cb: (theme: ThemeConfig, fonts: FontConfig) => void) {
  themeCallback = cb;
}

export function registerMeetingsHandler(cb: (meetings: MeetingInfo[]) => void) {
  meetingsCallback = cb;
  if (pendingMeetings) {
    cb(pendingMeetings);
    pendingMeetings = null;
  }
}

window.basilMeetingDetectedPanel = {
  onInit: (config: InitMessage) => {
    if (initCallback) {
      initCallback(config);
    } else {
      pendingInit = config;
    }
  },
  onThemeChanged: (theme: ThemeConfig, fonts: FontConfig) => themeCallback?.(theme, fonts),
  onMeetingsChanged: (meetings: MeetingInfo[]) => {
    if (meetingsCallback) {
      meetingsCallback(meetings);
    } else {
      pendingMeetings = meetings;
    }
  },
};

const swiftBridge = createSwiftBridge<SwiftMessage>('meetingDetectedPanelBridge', {
  onMissing: missingHandlerLogger('log', '[MeetingDetectedPanelBridge] No Swift handler, message:'),
});

function postToSwift(message: SwiftMessage) {
  swiftBridge.post(message);
}

export function startMeeting(promptKey: string) {
  postToSwift({ type: 'startMeeting', promptKey });
}

export function notifyReady() {
  postToSwift({ type: 'reactReady' });
}

export function dismissMeeting(promptKey: string) {
  postToSwift({ type: 'dismissMeeting', promptKey });
}

export function requestResize(width: number, height: number) {
  postToSwift({ type: 'requestResize', width, height });
}
