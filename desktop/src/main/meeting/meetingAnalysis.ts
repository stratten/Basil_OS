import type { BackendApiClient } from '../backend/backendApiClient';
import { parseApiReasoningModels, parseInstalledReasoningModels, parseModelSettings } from '../models/reasoningModels';
import { analysisModeDisplayName, buildAnalysisResultDto, mapAnalysisHistory, validMeetingStartTime, type MeetingAnalysisResultDto } from './meetingAnalysisResult';
import type { MeetingHistoryController } from './meetingHistory';
import { fetchMeeting } from './meetingHistory';
import type { AnalysisModelInfo, MeetingSession } from './meetingSession';
import { combineTranscripts, linesFromBackendTranscript, transcriptLineDto, type TranscriptLineDto } from './meetingTranscript';

type JsonRecord = Record<string, unknown>;

export interface MeetingAnalysisHooks {
  getPort(): number;
  getHostToken(): string | null;
  showAnalysisLoading(): void;
  showAnalysisResult(result: MeetingAnalysisResultDto): void;
}

function participantsFromField(field: string): string[] | null {
  const names = field
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  return names.length === 0 ? null : names;
}

/** Port of `LiveTranscriptionViewModel+Analysis` and `+AnalysisViewing`. */
export class MeetingAnalysisController {
  private analysisSocket: WebSocket | null = null;

  constructor(
    private readonly session: MeetingSession,
    private readonly api: BackendApiClient,
    private readonly history: MeetingHistoryController,
    private readonly hooks: MeetingAnalysisHooks,
  ) {}

  dispose(): void {
    this.cleanupAnalysisSocket();
  }

  /** `loadAnalysisModels`: local reasoning models sorted by name, every API reasoning model, and the saved reasoning model selected by id, then by display name, then the first model of the preferred kind. */
  async loadAnalysisModels(): Promise<void> {
    const vm = this.session.vm;
    vm.isLoadingAnalysisModels = true;
    try {
      const settings = parseModelSettings(await this.api.getJson<unknown>('/settings/models'));
      if (!settings) throw new Error('The model settings response was malformed.');
      const local: AnalysisModelInfo[] = parseInstalledReasoningModels(await this.api.getJson<unknown>('/models/installed')).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      const remote: AnalysisModelInfo[] = parseApiReasoningModels(await this.api.getJson<unknown>('/settings/api_models/reasoning'));
      if (this.session.isDisposed) return;
      vm.localAnalysisModels = local;
      vm.apiAnalysisModels = remote;
      vm.useApiModelsForAnalysis = settings.useApiModels;
      const all = [...local, ...remote];
      const current = settings.reasoningModel;
      const byId = all.find((model) => model.id === current);
      const byName = [...all].reverse().find((model) => model.displayName === current);
      if (byId) vm.selectedAnalysisModelId = byId.id;
      else if (byName) vm.selectedAnalysisModelId = byName.id;
      else if (settings.useApiModels && remote.length > 0) vm.selectedAnalysisModelId = remote[0].id;
      else vm.selectedAnalysisModelId = local[0]?.id ?? null;
      vm.isLoadingAnalysisModels = false;
    } catch {
      if (!this.session.isDisposed) vm.isLoadingAnalysisModels = false;
    }
  }

  async loadAnalysisHistory(meetingId: string): Promise<void> {
    const vm = this.session.vm;
    vm.isLoadingAnalysisHistory = true;
    try {
      const raw = await this.api.getJson<unknown>(`/meetings/${encodeURIComponent(meetingId)}/analyses`);
      if (this.session.isDisposed) return;
      const list = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as JsonRecord).analyses : raw;
      vm.analysisHistory = mapAnalysisHistory(list);
      vm.isLoadingAnalysisHistory = false;
    } catch {
      if (this.session.isDisposed) return;
      vm.analysisHistory = [];
      vm.isLoadingAnalysisHistory = false;
    }
  }

  /** `analysisViewTargetMeetingId`: which meeting an analysis file belongs to, or null when the request is stale. */
  analysisViewTargetMeetingId(filename: string, requestedMeetingId: string | null): string | null {
    const vm = this.session.vm;
    const loadedMeetingId = vm.selectedMeetingId ?? vm.activeAnalysisMeetingId;
    const historyFilenames = vm.analysisHistory.map((entry) => entry.filename);
    if (!requestedMeetingId) {
      if (vm.analysisResultRequestedFilename === filename && vm.analysisResultRequestedMeetingId !== null) return vm.analysisResultRequestedMeetingId;
      return historyFilenames.includes(filename) ? loadedMeetingId : null;
    }
    const entry = vm.meetings.find((meeting) => meeting.id === requestedMeetingId);
    const summary = entry?.analysisSummary as JsonRecord | null | undefined;
    if (summary && summary.latestFilename === filename) return requestedMeetingId;
    if (requestedMeetingId === loadedMeetingId && historyFilenames.includes(filename)) return requestedMeetingId;
    return null;
  }

  async viewAnalysis(meetingId: string, filename: string): Promise<void> {
    const vm = this.session.vm;
    if (vm.isLoadingAnalysisResult) return;
    vm.isLoadingAnalysisResult = true;
    vm.analysisResultRequestedFilename = filename;
    vm.analysisResultRequestedMeetingId = meetingId;
    vm.analysisResultLoadError = null;
    this.hooks.showAnalysisLoading();
    try {
      const raw = await this.api.getJson<unknown>(`/meetings/${encodeURIComponent(meetingId)}/analyses/${encodeURIComponent(filename)}`, 30_000);
      const analysis = raw && typeof raw === 'object' && !Array.isArray(raw) && 'analysis' in (raw as JsonRecord) ? (raw as JsonRecord).analysis : raw;
      const transcript = await this.transcriptLineDtosForAnalysis(meetingId);
      if (this.session.isDisposed) return;
      this.showAnalysisResults(analysis, filename, transcript);
      vm.analysisResultRequestedFilename = null;
      vm.analysisResultRequestedMeetingId = null;
    } catch {
      if (!this.session.isDisposed) vm.analysisResultLoadError = 'Couldn’t open this analysis. Please try again.';
    } finally {
      if (!this.session.isDisposed) vm.isLoadingAnalysisResult = false;
    }
  }

  /** The analyzed meeting's own transcript when it is not the one loaded; null means the loaded lines belong to it. */
  private async transcriptLineDtosForAnalysis(meetingId: string): Promise<TranscriptLineDto[] | null> {
    const vm = this.session.vm;
    if (meetingId === (vm.selectedMeetingId ?? this.session.currentMeetingId)) return null;
    const entry = vm.meetings.find((meeting) => meeting.id === meetingId);
    const members = Array.isArray(entry?.members) ? (entry!.members as JsonRecord[]) : [];
    try {
      if (members.length > 1) {
        const grouped = await this.history.groupedMeetingLines(members);
        return combineTranscripts(grouped.merged.microphone, grouped.merged.systemAudio).map(transcriptLineDto);
      }
      const { metadata, transcript } = await fetchMeeting(this.api, meetingId);
      return linesFromBackendTranscript(transcript, 'Microphone', metadata.isPostProcessed).map(transcriptLineDto);
    } catch {
      return [];
    }
  }

  /** `showAnalysisResults`: builds the DTO and shows the current name, purpose, and participants when the result belongs to a meeting being viewed. Throws when the analysis does not decode. */
  showAnalysisResults(analysis: unknown, filename: string | null, transcript: TranscriptLineDto[] | null): void {
    const vm = this.session.vm;
    const lines = transcript ?? vm.transcriptionLines.map(transcriptLineDto);
    const dto = buildAnalysisResultDto(analysis, filename, lines);
    const viewed = [vm.selectedMeetingId, this.session.currentMeetingId];
    const belongsToViewed = dto.meetingId !== null && viewed.includes(dto.meetingId);
    if (belongsToViewed) {
      const name = vm.meetingName.trim();
      if (name !== '') dto.meetingName = name;
      const purpose = vm.meetingPurpose.trim();
      dto.meetingPurpose = purpose === '' ? null : purpose;
      dto.participants = participantsFromField(vm.meetingParticipants);
    }
    if (!dto.meetingStartTime && dto.meetingId !== null) {
      const entry = vm.meetings.find((meeting) => meeting.id === dto.meetingId);
      dto.meetingStartTime = entry ? validMeetingStartTime(entry.startTime) : null;
    }
    this.hooks.showAnalysisResult(dto);
  }

  async deleteAnalysis(meetingId: string, filename: string): Promise<void> {
    try {
      await this.api.deleteJson(`/meetings/${encodeURIComponent(meetingId)}/analyses/${encodeURIComponent(filename)}`);
      if (!this.session.isDisposed) await this.loadAnalysisHistory(meetingId);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[BasilDesktop] Failed to delete analysis:', err instanceof Error ? err.message : String(err));
    }
  }

  retryFailedAnalysisModes(modes: string[], customInstructions: string | null): void {
    const vm = this.session.vm;
    if (modes.length === 0 || vm.isAnalyzing) return;
    vm.selectedAnalysisModes = [...new Set(modes)];
    vm.analysisCustomInstructions = customInstructions ?? '';
    void this.startMeetingAnalysis();
  }

  /** One analysis against the representative meeting; the backend merges the session's sources itself. Resolves once the run ends. */
  async startMeetingAnalysis(): Promise<void> {
    const vm = this.session.vm;
    const meetingId = this.session.currentMeetingId;
    if (meetingId === null || vm.selectedAnalysisModes.length === 0) {
      vm.analysisStartedAutomatically = false;
      return;
    }
    vm.isAnalyzing = true;
    vm.analysisJustCompleted = false;
    vm.analysisProgress = 0;
    vm.analysisMessage = 'Starting analysis...';
    vm.currentAnalysisMode = null;
    vm.activeAnalysisMeetingId = vm.selectedMeetingId ?? meetingId;
    try {
      const response = await this.api.requestRaw('POST', `/meetings/${encodeURIComponent(meetingId)}/analyze`, {
        model_id: vm.selectedAnalysisModelId,
        analysis_modes: [...vm.selectedAnalysisModes],
        custom_instructions: vm.analysisCustomInstructions === '' ? null : vm.analysisCustomInstructions,
      }, {}, 60_000);
      if (response.status !== 200) throw new Error('Failed to start analysis');
      await this.receiveAnalysisProgress(meetingId);
    } catch (err) {
      if (this.session.isDisposed) return;
      vm.analysisMessage = `Error: ${err instanceof Error ? err.message : String(err)}`;
      vm.isAnalyzing = false;
      vm.analysisStartedAutomatically = false;
    }
  }

  private receiveAnalysisProgress(meetingId: string): Promise<void> {
    const token = this.hooks.getHostToken();
    const url = `ws://127.0.0.1:${this.hooks.getPort()}/meetings/${encodeURIComponent(meetingId)}/analyze/status`;
    return new Promise((resolve) => {
      const socket = new WebSocket(url, token ? ['basil.v1', `basil.token.${token}`] : ['basil.v1']);
      this.analysisSocket = socket;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (this.analysisSocket === socket) this.analysisSocket = null;
        resolve();
      };
      socket.addEventListener('message', (event) => {
        try {
          const text = typeof event.data === 'string' ? event.data : Buffer.from(event.data as ArrayBuffer).toString('utf-8');
          const json = JSON.parse(text) as JsonRecord;
          if (json && typeof json === 'object' && this.handleAnalysisMessage(json)) {
            socket.close();
            finish();
          }
        } catch {
          // A frame that is not JSON is ignored, as the Swift receive loop ignores it.
        }
      });
      socket.addEventListener('close', () => {
        if (!settled && this.session.vm.isAnalyzing && !this.session.isDisposed) {
          this.session.vm.analysisMessage = 'Connection error: The analysis status connection closed.';
          this.session.vm.isAnalyzing = false;
          this.session.vm.analysisStartedAutomatically = false;
          // The run may have finished and saved even though its final frame was lost, so the lists are re-read from the backend.
          void this.history.loadMeetingHistory();
          if (this.session.isViewingActiveAnalysisMeeting && this.session.vm.activeAnalysisMeetingId !== null) void this.loadAnalysisHistory(this.session.vm.activeAnalysisMeetingId);
        }
        finish();
      });
      socket.addEventListener('error', () => {
        // The close handler reports the failure.
      });
    });
  }

  /** Returns true when the message ends the run. */
  private handleAnalysisMessage(json: JsonRecord): boolean {
    const vm = this.session.vm;
    if (this.session.isDisposed) return true;
    switch (json.type) {
      case 'progress':
        if (typeof json.overall_progress === 'number') vm.analysisProgress = json.overall_progress;
        if (typeof json.message === 'string') vm.analysisMessage = json.message;
        if (typeof json.current_mode === 'string') vm.currentAnalysisMode = analysisModeDisplayName(json.current_mode);
        return false;
      case 'complete':
        this.handleAnalysisComplete(json);
        return true;
      case 'error':
        vm.analysisMessage = `Error: ${typeof json.message === 'string' ? json.message : 'Unknown error'}`;
        vm.isAnalyzing = false;
        vm.analysisStartedAutomatically = false;
        return true;
      default:
        return false;
    }
  }

  private handleAnalysisComplete(json: JsonRecord): void {
    const vm = this.session.vm;
    void this.history.loadMeetingHistory();
    if (this.session.isViewingActiveAnalysisMeeting && vm.activeAnalysisMeetingId !== null) void this.loadAnalysisHistory(vm.activeAnalysisMeetingId);
    const analysis = json.analysis;
    if (!analysis || typeof analysis !== 'object') {
      vm.analysisMessage = 'Analysis complete but data missing';
      vm.isAnalyzing = false;
      vm.analysisStartedAutomatically = false;
      return;
    }
    try {
      const filename = typeof json.filename === 'string' ? json.filename : null;
      if (this.session.isViewingActiveAnalysisMeeting) this.showAnalysisResults(analysis, filename, null);
      else buildAnalysisResultDto(analysis, filename);
      vm.analysisProgress = 1;
      vm.analysisMessage = 'Analysis complete';
      vm.isAnalyzing = false;
      vm.analysisStartedAutomatically = false;
      vm.analysisJustCompleted = true;
      vm.selectedAnalysisModes = [];
      vm.analysisCustomInstructions = '';
    } catch {
      vm.analysisMessage = 'Error parsing results';
      vm.isAnalyzing = false;
      vm.analysisStartedAutomatically = false;
    }
  }

  cleanupAnalysisSocket(): void {
    const socket = this.analysisSocket;
    this.analysisSocket = null;
    if (socket) {
      try {
        socket.close();
      } catch {
        // Already closed.
      }
    }
  }
}
