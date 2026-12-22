import type { MeetingSession } from './meetingSession';
import type { TranscriptionLine } from './meetingTranscript';

export interface ResumeRecordingOptions {
  sessionId: string;
  timelineOffsetSeconds: number;
  recordingPartIndex: number;
  resumedFromMeetingId: string | null;
}

/** `prepareFreshRecordingSession`: a new meeting with no ids and an empty transcript. */
export function prepareFreshRecordingSession(session: MeetingSession): void {
  const vm = session.vm;
  vm.recordingMode = 'fresh';
  vm.resumeTimelineOffsetSeconds = 0;
  vm.recordingPartIndex = 0;
  vm.resumedFromMeetingId = null;
  vm.microphoneMeetingId = null;
  vm.systemAudioMeetingId = null;
  vm.sessionId = null;
  vm.selectedMeetingId = null;
  vm.isViewingPastMeeting = false;
  vm.transcriptionLines = [];
  vm.microphoneTranscript = [];
  vm.systemAudioTranscript = [];
}

/** `prepareResumeRecordingSession`: fresh part ids on the shared session, with the loaded transcript kept and seeded into the per-source buffers. */
export function prepareResumeRecordingSession(session: MeetingSession, options: ResumeRecordingOptions): void {
  const vm = session.vm;
  vm.recordingMode = 'resume';
  vm.resumeTimelineOffsetSeconds = Math.max(0, options.timelineOffsetSeconds);
  vm.recordingPartIndex = options.recordingPartIndex;
  vm.resumedFromMeetingId = options.resumedFromMeetingId;
  vm.microphoneMeetingId = null;
  vm.systemAudioMeetingId = null;
  vm.sessionId = options.sessionId;
  vm.isViewingPastMeeting = false;
  vm.selectedMeetingId = null;
  if (vm.microphoneTranscript.length > 0 || vm.systemAudioTranscript.length > 0 || vm.transcriptionLines.length === 0) return;
  const microphone: TranscriptionLine[] = [];
  const system: TranscriptionLine[] = [];
  for (const line of vm.transcriptionLines) {
    if (line.source === 'SystemAudio') system.push({ ...line, lineComplete: true, source: 'SystemAudio' });
    else microphone.push({ ...line, lineComplete: true, source: 'Microphone' });
  }
  vm.microphoneTranscript = microphone;
  vm.systemAudioTranscript = system;
}

/** Port of `+AutoEnd`: only a recording bound to a meeting app is ever stopped by that app's end events. */
export class MeetingAutoEnd {
  constructor(private readonly session: MeetingSession) {}

  shouldFinalize(bundleId: string): boolean {
    const vm = this.session.vm;
    return vm.isRecording && !vm.isAutoEndDismissed && vm.autoStartedBundleId === bundleId;
  }

  adoptSource(bundleId: string): boolean {
    const vm = this.session.vm;
    if (!vm.isAwaitingAutoEndSource || vm.autoStartedBundleId !== null || bundleId === '') return false;
    vm.autoStartedBundleId = bundleId;
    vm.isAwaitingAutoEndSource = false;
    return true;
  }

  /** With more than one app in a call it is unclear which one this recording is of, so nothing binds until one is left. */
  adoptSourceFromProbe(bundleIds: string[]): boolean {
    const vm = this.session.vm;
    if (!vm.isRecording || !vm.isAwaitingAutoEndSource || vm.autoStartedBundleId !== null) return false;
    const candidates = [...new Set(bundleIds.filter((id) => id !== ''))];
    return candidates.length === 1 ? this.adoptSource(candidates[0]) : false;
  }

  beginCountdown(bundleId: string, deadlineEpochMs: number, totalSeconds: number): void {
    if (!this.shouldFinalize(bundleId) || totalSeconds <= 0) return;
    const current = this.session.vm.autoEndCountdown;
    if (current?.deadlineEpochMs === deadlineEpochMs && current.totalSeconds === totalSeconds) return;
    this.session.vm.autoEndCountdown = { deadlineEpochMs, totalSeconds };
  }

  endCountdown(bundleId: string): void {
    const vm = this.session.vm;
    if (vm.autoStartedBundleId !== bundleId || vm.autoEndCountdown === null) return;
    vm.autoEndCountdown = null;
  }

  dismiss(): void {
    const vm = this.session.vm;
    if (!vm.isRecording) return;
    vm.isAutoEndDismissed = true;
    vm.autoEndCountdown = null;
  }
}
