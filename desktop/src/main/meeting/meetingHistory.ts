import { randomUUID } from 'node:crypto';
import type { BackendApiClient } from '../backend/backendApiClient';
import { mapMeetingListItems } from './meetingListItems';
import { defaultMeetingName, searchFiltersAreActive, type MeetingSearchFilters, type MeetingSession } from './meetingSession';
import {
  combineTranscripts,
  linesFromBackendTranscript,
  mergeGroupedTranscript,
  parseInternetDateTime,
  type AudioSource,
  type GroupedMemberInput,
  type TranscriptionLine,
} from './meetingTranscript';

type JsonRecord = Record<string, unknown>;

export const MEETING_HISTORY_PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 300;
const METADATA_SAVE_DELAY_MS = 750;
export const SIDEBAR_COLLAPSED_DEFAULTS_KEY = 'liveTranscription.sidebarCollapsed';

export interface MeetingMetadata {
  name: string;
  purpose: string | null;
  participants: string[];
  audioPath: string | null;
  isPostProcessed: boolean;
  durationSeconds: number | null;
  audioSource: string | null;
}

export interface MeetingHistoryHooks {
  loadAnalysisHistory(meetingId: string): Promise<void>;
  loadLiveTranscriptionDefault(): Promise<void>;
  attemptDeferredTailRetranscription(meetingId: string, source: AudioSource, durationSeconds: number): void;
  prepareResumeRecordingSession(options: { sessionId: string; timelineOffsetSeconds: number; recordingPartIndex: number; resumedFromMeetingId: string }): void;
  startRecording(): void;
  resetStreamTiming(): void;
  persistSidebarCollapsed(collapsed: boolean): void;
}

const sameFilters = (left: MeetingSearchFilters, right: MeetingSearchFilters): boolean => JSON.stringify(left) === JSON.stringify(right);

const asRecord = (value: unknown): JsonRecord => (value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : {});

/** `APIClient.getMeeting(id:)`: the metadata plus the transcript, which is null when the meeting has none. */
export async function fetchMeeting(api: BackendApiClient, meetingId: string): Promise<{ metadata: MeetingMetadata; transcript: unknown }> {
  const raw = asRecord(await api.getJson<unknown>(`/meetings/${encodeURIComponent(meetingId)}`, 30_000));
  const metadata = asRecord(raw.metadata);
  if (typeof metadata.name !== 'string') throw new Error('The meeting response had no metadata.');
  return {
    metadata: {
      name: metadata.name,
      purpose: typeof metadata.purpose === 'string' ? metadata.purpose : null,
      participants: Array.isArray(metadata.participants) ? metadata.participants.filter((p): p is string => typeof p === 'string') : [],
      audioPath: typeof metadata.audio_path === 'string' ? metadata.audio_path : null,
      isPostProcessed: metadata.is_post_processed === true,
      durationSeconds: typeof metadata.duration_seconds === 'number' ? metadata.duration_seconds : null,
      audioSource: typeof metadata.audio_source === 'string' ? metadata.audio_source : null,
    },
    transcript: raw.transcript ?? null,
  };
}

/** The `/meetings` or `/meetings/search` path for one page, as `APIClient.listMeetings` and `searchMeetings` build it. */
export function meetingHistoryPagePath(query: string, filters: MeetingSearchFilters, limit: number, offset: number): string {
  if (query === '' && !searchFiltersAreActive(filters)) return `/meetings?limit=${limit}&offset=${offset}`;
  const params = new URLSearchParams();
  params.append('limit', String(limit));
  params.append('offset', String(offset));
  if (query !== '') {
    params.append('query', query);
    params.append('query_mode', filters.queryMode);
  }
  const textFilters: Array<[string, string, string]> = [
    ['name', filters.name, filters.nameMode],
    ['purpose', filters.purpose, filters.purposeMode],
    ['participants', filters.participants, filters.participantsMode],
    ['transcript', filters.transcript, filters.transcriptMode],
    ['source', filters.source, filters.sourceMode],
  ];
  for (const [name, value, mode] of textFilters) {
    if (value.trim() === '') continue;
    params.append(name, value);
    params.append(`${name}_mode`, mode);
  }
  if (filters.startDate !== null) params.append('start_date', filters.startDate);
  if (filters.endDate !== null) params.append('end_date', filters.endDate);
  if (filters.processing !== 'any') params.append('processing', filters.processing);
  if (filters.analysis !== 'any') params.append('analysis', filters.analysis);
  return `/meetings/search?${params.toString()}`;
}

/** Port of `LiveTranscriptionViewModel+History` and `+MetadataPersistence`. */
export class MeetingHistoryController {
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private metadataSaveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly session: MeetingSession,
    private readonly api: BackendApiClient,
    private readonly hooks: MeetingHistoryHooks,
  ) {}

  dispose(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    if (this.metadataSaveTimer) clearTimeout(this.metadataSaveTimer);
    this.searchTimer = null;
    this.metadataSaveTimer = null;
  }

  private async fetchPage(query: string, filters: MeetingSearchFilters, offset: number): Promise<{ meetings: JsonRecord[]; hasMore: boolean }> {
    const raw = await this.api.getJson<unknown>(meetingHistoryPagePath(query, filters, MEETING_HISTORY_PAGE_SIZE + 1, offset), 30_000);
    const fetched = mapMeetingListItems(raw);
    return { meetings: fetched.slice(0, MEETING_HISTORY_PAGE_SIZE), hasMore: fetched.length > MEETING_HISTORY_PAGE_SIZE };
  }

  async loadMeetingHistory(): Promise<void> {
    const vm = this.session.vm;
    vm.meetingHistoryRequestGeneration += 1;
    const generation = vm.meetingHistoryRequestGeneration;
    vm.isLoadingMeetings = true;
    vm.isLoadingMoreMeetings = false;
    vm.meetingHistoryLoadMoreError = null;
    const query = vm.meetingSearchText.trim();
    const filters = vm.meetingSearchFilters;
    try {
      const page = await this.fetchPage(query, filters, 0);
      if (this.session.isDisposed || generation !== vm.meetingHistoryRequestGeneration || !sameFilters(filters, vm.meetingSearchFilters)) return;
      vm.meetings = page.meetings;
      vm.hasMoreMeetings = page.hasMore;
      vm.isLoadingMeetings = false;
    } catch {
      if (this.session.isDisposed || generation !== vm.meetingHistoryRequestGeneration) return;
      vm.meetings = [];
      vm.hasMoreMeetings = false;
      vm.isLoadingMeetings = false;
    }
  }

  async loadMoreMeetingHistory(): Promise<void> {
    const vm = this.session.vm;
    if (vm.isLoadingMeetings || vm.isLoadingMoreMeetings || !vm.hasMoreMeetings) return;
    const generation = vm.meetingHistoryRequestGeneration;
    const query = vm.meetingSearchText.trim();
    const filters = vm.meetingSearchFilters;
    const offset = vm.meetings.length;
    vm.isLoadingMoreMeetings = true;
    vm.meetingHistoryLoadMoreError = null;
    try {
      const page = await this.fetchPage(query, filters, offset);
      if (this.session.isDisposed || generation !== vm.meetingHistoryRequestGeneration || query !== vm.meetingSearchText.trim() || !sameFilters(filters, vm.meetingSearchFilters)) return;
      const existing = new Set(vm.meetings.map((meeting) => meeting.id));
      const additions = page.meetings.filter((meeting) => !existing.has(meeting.id));
      vm.meetings = [...vm.meetings, ...additions];
      vm.hasMoreMeetings = page.hasMore && additions.length > 0;
      vm.isLoadingMoreMeetings = false;
    } catch {
      if (this.session.isDisposed || generation !== vm.meetingHistoryRequestGeneration) return;
      vm.meetingHistoryLoadMoreError = 'Could not load more meetings.';
      vm.isLoadingMoreMeetings = false;
    }
  }

  /** `triggerMeetingSearch`: a 300 ms debounce, so each keystroke does not send a request. */
  triggerMeetingSearch(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      if (!this.session.isDisposed) void this.loadMeetingHistory();
    }, SEARCH_DEBOUNCE_MS);
  }

  setSidebarCollapsed(collapsed: boolean): void {
    this.session.vm.isSidebarCollapsed = collapsed;
    this.hooks.persistSidebarCollapsed(collapsed);
  }

  /** `clearInactivePostProcessingDisplay(for:)`. */
  clearInactivePostProcessingDisplay(selectedId: string | null): void {
    const vm = this.session.vm;
    if (vm.activePostProcessingMeetingId === selectedId) return;
    vm.postProcessingProgress = 0;
    vm.postProcessingAggregateProgress = 0;
    vm.postProcessingMessage = '';
    vm.postProcessingStage = '';
    vm.postProcessingCurrentTime = 0;
    vm.postProcessingTotalTime = 0;
    vm.postProcessingETA = 0;
  }

  async selectMeeting(meetingId: string): Promise<void> {
    const vm = this.session.vm;
    if (vm.isRecording) return;
    const listEntry = vm.meetings.find((meeting) => meeting.id === meetingId) ?? null;
    vm.selectedMeetingId = meetingId;
    vm.isViewingPastMeeting = true;
    vm.analysisJustCompleted = false;
    this.clearInactivePostProcessingDisplay(meetingId);
    if (listEntry) {
      vm.meetingName = String(listEntry.name ?? '');
      vm.meetingPurpose = typeof listEntry.purpose === 'string' ? listEntry.purpose : '';
      vm.meetingParticipants = Array.isArray(listEntry.participants) ? (listEntry.participants as string[]).join(', ') : '';
    }
    vm.transcriptionLines = [];
    vm.microphoneTranscript = [];
    vm.systemAudioTranscript = [];
    vm.microphoneMeetingId = null;
    vm.systemAudioMeetingId = null;
    vm.hasRecordedAudio = false;
    vm.hasTranscription = false;
    vm.analysisHistory = [];
    vm.isLoadingAnalysisHistory = true;

    const members = Array.isArray(listEntry?.members) ? (listEntry!.members as JsonRecord[]) : [];
    if (members.length > 1) {
      await this.loadGroupedMeeting(meetingId, members, typeof listEntry?.name === 'string' ? listEntry.name : null);
      return;
    }

    try {
      const { metadata, transcript } = await fetchMeeting(this.api, meetingId);
      if (this.session.isDisposed || vm.selectedMeetingId !== meetingId) return;
      vm.meetingName = metadata.name;
      vm.meetingPurpose = metadata.purpose ?? '';
      vm.meetingParticipants = metadata.participants.join(', ');
      vm.transcriptionLines = transcript ? linesFromBackendTranscript(transcript, 'Microphone', metadata.isPostProcessed) : [];
      vm.microphoneMeetingId = meetingId;
      vm.systemAudioMeetingId = null;
      vm.hasRecordedAudio = metadata.audioPath !== null;
      vm.hasTranscription = vm.transcriptionLines.length > 0;

      if (!metadata.isPostProcessed && metadata.audioPath !== null && metadata.durationSeconds !== null && metadata.durationSeconds > 0) {
        const source: AudioSource = (metadata.audioSource ?? '').toLowerCase() === 'microphone' ? 'Microphone' : 'SystemAudio';
        this.hooks.attemptDeferredTailRetranscription(meetingId, source, metadata.durationSeconds);
      }
      await this.hooks.loadAnalysisHistory(meetingId);
    } catch {
      if (this.session.isDisposed || vm.selectedMeetingId !== meetingId) return;
      vm.selectedMeetingId = null;
      vm.isViewingPastMeeting = false;
      vm.isLoadingAnalysisHistory = false;
      vm.statusMessage = 'Failed to load meeting';
    }
  }

  /** Every member recording's lines tagged by source and merged onto one timeline, plus the per-source ids the latest part of each source owns. */
  async groupedMeetingLines(members: JsonRecord[], representativeId: string | null = null) {
    const inputs: GroupedMemberInput[] = [];
    let microphoneId: string | null = null;
    let systemAudioId: string | null = null;
    let anyAudio = false;
    let representative: MeetingMetadata | null = null;
    const deferred: Array<{ meetingId: string; source: AudioSource; durationSeconds: number }> = [];
    for (const member of members) {
      const memberId = String(member.id ?? '');
      const { metadata, transcript } = await fetchMeeting(this.api, memberId);
      const isMicrophone = String(member.source ?? '').toLowerCase() === 'microphone';
      const source: AudioSource = isMicrophone ? 'Microphone' : 'SystemAudio';
      inputs.push({
        source,
        recordingPartIndex: typeof member.recordingPartIndex === 'number' ? member.recordingPartIndex : 0,
        startMs: parseInternetDateTime(typeof member.startTime === 'string' ? member.startTime : null),
        lines: linesFromBackendTranscript(transcript, source, member.isPostProcessed === true),
      });
      if (isMicrophone) microphoneId = memberId;
      else systemAudioId = memberId;
      if (metadata.audioPath !== null) anyAudio = true;
      if (memberId === representativeId || representative === null) representative = metadata;
      if (!metadata.isPostProcessed && metadata.audioPath !== null && metadata.durationSeconds !== null && metadata.durationSeconds > 0) {
        deferred.push({ meetingId: memberId, source, durationSeconds: metadata.durationSeconds });
      }
    }
    return { merged: mergeGroupedTranscript(inputs), microphoneId, systemAudioId, anyAudio, representative, deferred };
  }

  private async loadGroupedMeeting(representativeId: string, members: JsonRecord[], displayName: string | null): Promise<void> {
    const vm = this.session.vm;
    try {
      const grouped = await this.groupedMeetingLines(members, representativeId);
      for (const job of grouped.deferred) this.hooks.attemptDeferredTailRetranscription(job.meetingId, job.source, job.durationSeconds);
      if (this.session.isDisposed || vm.selectedMeetingId !== representativeId) return;
      if (grouped.representative) {
        vm.meetingName = displayName ?? grouped.representative.name;
        vm.meetingPurpose = grouped.representative.purpose ?? '';
        vm.meetingParticipants = grouped.representative.participants.join(', ');
      }
      vm.microphoneTranscript = grouped.merged.microphone;
      vm.systemAudioTranscript = grouped.merged.systemAudio;
      this.updateCombinedTranscript();
      vm.microphoneMeetingId = grouped.microphoneId;
      vm.systemAudioMeetingId = grouped.systemAudioId;
      vm.hasRecordedAudio = grouped.anyAudio;
      vm.hasTranscription = vm.transcriptionLines.length > 0;
      await this.hooks.loadAnalysisHistory(representativeId);
    } catch {
      if (this.session.isDisposed || vm.selectedMeetingId !== representativeId) return;
      vm.selectedMeetingId = null;
      vm.isViewingPastMeeting = false;
      vm.isLoadingAnalysisHistory = false;
      vm.statusMessage = 'Failed to load meeting';
    }
  }

  updateCombinedTranscript(): void {
    const vm = this.session.vm;
    vm.transcriptionLines = combineTranscripts(vm.microphoneTranscript, vm.systemAudioTranscript);
  }

  async startNewMeeting(): Promise<void> {
    const vm = this.session.vm;
    vm.transcriptionLines = [];
    vm.microphoneTranscript = [];
    vm.systemAudioTranscript = [];
    vm.microphoneMeetingId = null;
    vm.systemAudioMeetingId = null;
    vm.sessionId = null;
    vm.selectedMeetingId = null;
    vm.hasRecordedAudio = false;
    vm.hasTranscription = false;
    vm.isViewingPastMeeting = false;
    vm.recordingMode = 'fresh';
    vm.resumeTimelineOffsetSeconds = 0;
    vm.recordingPartIndex = 0;
    vm.resumedFromMeetingId = null;
    this.hooks.resetStreamTiming();
    if (vm.isPostProcessing) {
      this.clearInactivePostProcessingDisplay(null);
    } else {
      vm.postProcessingProgress = 0;
      vm.postProcessingAggregateProgress = 0;
      vm.postProcessingMessage = '';
      vm.postProcessingStage = '';
      vm.postProcessingCurrentTime = 0;
      vm.postProcessingTotalTime = 0;
      vm.postProcessingETA = 0;
      vm.postProcessingStartedAutomatically = false;
      vm.activePostProcessingMeetingId = null;
    }
    vm.windowRetranscriptionStatus = null;
    vm.isApplyingWindowedRetranscription = false;
    vm.sessionAutomationSeeded = false;
    vm.liveTranscriptionSelectionTouched = false;
    vm.sessionLiveEngineOverride = null;
    if (!vm.isAnalyzing) {
      vm.analysisJustCompleted = false;
      vm.analysisProgress = 0;
      vm.analysisMessage = '';
      vm.analysisStartedAutomatically = false;
      vm.activeAnalysisMeetingId = null;
    }
    vm.selectedAnalysisModes = [];
    vm.analysisCustomInstructions = '';
    vm.meetingName = defaultMeetingName();
    vm.meetingPurpose = '';
    vm.meetingParticipants = '';
    vm.statusMessage = 'Ready to start transcription';
    vm.connectionState = 'ready';
    await this.hooks.loadLiveTranscriptionDefault();
    await this.loadMeetingHistory();
  }

  async deleteMeeting(meetingId: string): Promise<void> {
    try {
      await this.api.deleteJson(`/meetings/${encodeURIComponent(meetingId)}`, 30_000);
      if (this.session.vm.selectedMeetingId === meetingId) await this.startNewMeeting();
      await this.loadMeetingHistory();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[BasilDesktop] Failed to delete meeting:', err instanceof Error ? err.message : String(err));
    }
  }

  cancelScheduledMetadataSave(): void {
    if (this.metadataSaveTimer) clearTimeout(this.metadataSaveTimer);
    this.metadataSaveTimer = null;
  }

  /** `scheduleMeetingMetadataSave`: a viewed past meeting's edits are saved 750 ms after the last change, then the history reloads. */
  scheduleMeetingMetadataSave(): void {
    const vm = this.session.vm;
    const meetingId = vm.selectedMeetingId;
    if (!vm.isViewingPastMeeting || meetingId === null || vm.isRecording) return;
    const name = vm.meetingName.trim();
    if (name === '') return;
    const purpose = vm.meetingPurpose.trim();
    const participants = vm.meetingParticipants
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '');
    if (this.metadataSaveTimer) clearTimeout(this.metadataSaveTimer);
    this.metadataSaveTimer = setTimeout(() => {
      this.metadataSaveTimer = null;
      void (async () => {
        try {
          await this.api.putJson(`/meetings/${encodeURIComponent(meetingId)}`, { name, purpose: purpose === '' ? null : purpose, participants });
          if (!this.session.isDisposed) await this.loadMeetingHistory();
        } catch (err) {
          // eslint-disable-next-line no-console
          console.warn('[BasilDesktop] Failed to save meeting metadata edits:', err instanceof Error ? err.message : String(err));
        }
      })();
    }, METADATA_SAVE_DELAY_MS);
  }

  async resumeSelectedMeeting(): Promise<void> {
    const vm = this.session.vm;
    if (vm.isRecording) return;
    const meetingId = vm.selectedMeetingId;
    if (meetingId === null) return;
    const listEntry = vm.meetings.find((meeting) => meeting.id === meetingId) ?? null;
    const resumeSessionId = (typeof listEntry?.sessionId === 'string' ? listEntry.sessionId : null) ?? vm.sessionId ?? randomUUID();
    const members = Array.isArray(listEntry?.members) ? (listEntry!.members as JsonRecord[]) : [];
    const partIndexes = members.map((member) => member.recordingPartIndex).filter((value): value is number => typeof value === 'number');
    const nextPartIndex = (partIndexes.length > 0 ? Math.max(...partIndexes) : 0) + 1;
    this.hooks.prepareResumeRecordingSession({
      sessionId: resumeSessionId,
      timelineOffsetSeconds: this.computeResumeTimelineOffset(listEntry, members),
      recordingPartIndex: nextPartIndex,
      resumedFromMeetingId: meetingId,
    });
    this.hooks.startRecording();
  }

  private computeResumeTimelineOffset(listEntry: JsonRecord | null, members: JsonRecord[]): number {
    let offset = 0;
    for (const line of this.session.vm.transcriptionLines as TranscriptionLine[]) {
      if (line.timelineEndSeconds !== null) offset = Math.max(offset, line.timelineEndSeconds);
    }
    for (const member of members) {
      const memberOffset = typeof member.timelineOffsetSeconds === 'number' ? member.timelineOffsetSeconds : 0;
      const memberDuration = typeof member.durationSeconds === 'number' ? member.durationSeconds : 0;
      offset = Math.max(offset, memberOffset + memberDuration);
    }
    if (typeof listEntry?.durationSeconds === 'number') offset = Math.max(offset, listEntry.durationSeconds);
    return offset;
  }

  /** `autoViewJustFinishedSession`: after a recording stops, view the meeting it produced, then select its grouped history entry once the list has it. */
  autoViewJustFinishedSession(): void {
    const vm = this.session.vm;
    const justViewedId = vm.microphoneMeetingId ?? vm.systemAudioMeetingId;
    if (justViewedId === null) return;
    if (!vm.hasRecordedAudio && vm.transcriptionLines.length === 0) return;
    vm.selectedMeetingId = justViewedId;
    vm.isViewingPastMeeting = true;
    const finishedSessionId = vm.sessionId;
    void this.loadMeetingHistory().then(() => {
      if (this.session.isDisposed || !vm.isViewingPastMeeting || vm.selectedMeetingId !== justViewedId) return;
      if (finishedSessionId === null) return;
      const representative = vm.meetings.find((meeting) => meeting.sessionId === finishedSessionId);
      if (representative) vm.selectedMeetingId = String(representative.id);
    });
  }
}
