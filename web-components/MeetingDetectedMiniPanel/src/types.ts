import type { ThemeConfig as SharedThemeConfig } from '@shared/theme/webTheme';

export type ThemeConfig = SharedThemeConfig & {
  backgroundPrimary: string;
  primary: string;
  processingRgb?: string;
  secondary: string;
  textPrimary: string;
};

export interface FontConfig {
  fontFamily: string;
  fontFamilyMedium: string;
  fontFamilyBold: string;
}

export interface InitMessage {
  theme: ThemeConfig;
  fonts: FontConfig;
}

export interface MeetingInfo {
  /** Names one meeting (a calendar event occurrence or one call in a meeting app); tells the stacked cards apart. */
  promptKey: string;
  appName: string;
  bundleID: string;
  mode: string;
  displayTitle: string;
  calendarTitle: string;
  calendarName: string;
  calendarAttendees: string[];
  calendarJoinURL: string;
  calendarHasCallInfo: boolean;
  calendarEventID: string;
  canJoinMeeting: boolean;
}

export type SwiftMessage =
  | { type: 'reactReady' }
  | { type: 'startMeeting'; promptKey: string }
  | { type: 'dismissMeeting'; promptKey: string }
  | { type: 'requestResize'; width: number; height: number };
