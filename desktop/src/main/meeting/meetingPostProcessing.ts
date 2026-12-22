import { randomUUID } from 'node:crypto';
import type { BackendApiClient } from '../backend/backendApiClient';
import type { CapturePostProcessingHooks } from './meetingCapture';
import type { MeetingAnalysisController } from './meetingAnalysis';
import { isAnalysisMode } from './meetingAnalysisResult';
import type { MeetingHistoryController } from './meetingHistory';
import type { MeetingSession, WindowRetranscriptionStatus } from './meetingSession';
import { aggregateProgress, audioSourceDisplayName, linesFromPostProcessingSegments, nextCheckpointEnd, planOnStopWindow, postProcessingPlan, spliceByRange } from './meetingTimelineSplice';
import { combineTranscripts, type AudioSource } from './meetingTranscript';

type JsonRecord = Record<string, unknown>;
type Track = { meetingId: string; source: AudioSource };

export interface MeetingPostProcessingDeps {
  getPort(): number;
  getHostToken(): string | null;
  /** `recordingClock.elapsedSeconds()`; it keeps the final value after a stop for the tail pass. */
  elapsedSeconds(): number;
  /** `recordingStartTime != nil`. */
  hasRecordingStarted(): boolean;
}

const asRecord = (value: unknown): JsonRecord => (value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : {});
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface MeetingMemberRecord {
  id: string;
  source: string | null;
  startTime: string | null;
  durationSeconds: number | null;
  recordingPartIndex: number | null;
}

/** Port of `+PostProcessing`, `+Retranscription`, `+RetranscriptionPreload`, and the post-stop automation in `+AudioEngine`. */
export class MeetingPostProcessingController implements CapturePostProcessingHooks {
  private processingMeetingIds: string[] = [];
  private completedMeetingIds = new Set<string>();
  private currentProcessingSource: AudioSource | null = null;
  private partialStartedSources = new Set<AudioSource>();
  private aggregateTotalSeconds = 0;
  private completedTrackSeconds = 0;
  private currentTrackDurationSeconds = 0;
  private isGroupedReloadRun = false;
  private sourceStartOffsets: Partial<Record<AudioSource, number>> = {};
  private socket: WebSocket | null = null;
  private cadenceTimer: ReturnType<typeof setTimeout> | null = null;
  private cadenceGeneration = 0;
  private windowInFlight = false;
  private checkpoints = new Map<string, number>();
  private applyingClearTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly session: MeetingSession,
    private readonly api: BackendApiClient,
    private readonly history: MeetingHistoryController,
    private readonly analysis: MeetingAnalysisController,
    private readonly deps: MeetingPostProcessingDeps,
  ) {}

  dispose(): void {
    this.stopRetranscribeCadence();
    this.socket?.close();
    this.socket = null;
    if (this.applyingClearTimer) clearTimeout(this.applyingClearTimer);
  }

  private get isViewingActiveJob(): boolean {
    const vm = this.session.vm;
    return vm.activePostProcessingMeetingId === (vm.selectedMeetingId ?? this.session.currentMeetingId);
  }

  private liveTracks(): Track[] {
    const vm = this.session.vm;
    const tracks: Track[] = [];
    if (vm.microphoneMeetingId !== null) tracks.push({ meetingId: vm.microphoneMeetingId, source: 'Microphone' });
    if (vm.systemAudioMeetingId !== null) tracks.push({ meetingId: vm.systemAudioMeetingId, source: 'SystemAudio' });
    return tracks;
  }

  private matchingMembers(ids: string[]): MeetingMemberRecord[] {
    const wanted = new Set(ids);
    const found: MeetingMemberRecord[] = [];
    for (const meeting of this.session.vm.meetings) {
      const members = meeting.members;
      if (!Array.isArray(members)) continue;
      for (const member of members as MeetingMemberRecord[]) if (wanted.has(member.id)) found.push(member);
    }
    return found;
  }

  private groupedMembersForPostProcessing(): Track[] {
    const selectedId = this.session.vm.selectedMeetingId;
    if (selectedId === null) return [];
    const grouped = this.session.vm.meetings.find((meeting) => meeting.id === selectedId || (Array.isArray(meeting.members) && (meeting.members as MeetingMemberRecord[]).some((m) => m.id === selectedId)));
    const members = grouped && Array.isArray(grouped.members) ? (grouped.members as MeetingMemberRecord[]) : [];
    const rank = (source: string | null) => ((source ?? '').toLowerCase() === 'microphone' ? 0 : 1);
    return [...members]
      .sort((a, b) => (a.recordingPartIndex ?? 0) - (b.recordingPartIndex ?? 0) || rank(a.source) - rank(b.source))
      .map((member) => ({ meetingId: member.id, source: rank(member.source) === 0 ? 'Microphone' : 'SystemAudio' }));
  }

  private computeSourceStartOffsets(ids: string[]): Partial<Record<AudioSource, number>> {
    const members = this.matchingMembers(ids);
    const starts = members.map((m) => (m.startTime ? Date.parse(m.startTime) : NaN)).filter((t) => Number.isFinite(t));
    if (starts.length === 0) return {};
    const origin = Math.min(...starts);
    const offsets: Partial<Record<AudioSource, number>> = {};
    for (const member of members) {
      const start = member.startTime ? Date.parse(member.startTime) : NaN;
      if (!Number.isFinite(start)) continue;
      offsets[(member.source ?? '').toLowerCase() === 'microphone' ? 'Microphone' : 'SystemAudio'] = Math.max(0, (start - origin) / 1000);
    }
    return offsets;
  }

  private updateCombinedTranscript(): void {
    const vm = this.session.vm;
    vm.transcriptionLines = combineTranscripts(vm.microphoneTranscript, vm.systemAudioTranscript);
  }

  /** `startPostProcessing(operation:startedAutomatically:)`: every part and source of the viewed grouped meeting, or the just-stopped tracks. */
  async startPostProcessing(operation = 'both', startedAutomatically = false): Promise<void> {
    const vm = this.session.vm;
    const groupedMembers = this.groupedMembersForPostProcessing();
    const tracks = groupedMembers.length > 0 ? groupedMembers : this.liveTracks();
    const isGroupedReloadRun = groupedMembers.length > 0;
    const groupedReloadMeetingId = vm.selectedMeetingId;
    const workOwnerId = vm.selectedMeetingId ?? tracks[0]?.meetingId ?? null;
    const autoAnalyzeOnCompletion = vm.sessionAutoAnalyzeOnComplete;
    const autoAnalyzeTiming = vm.sessionAutoAnalyzeTiming;
    if (tracks.length === 0 || vm.postProcessingModel === '') return;
    if (operation === 'diarize' && !vm.hasTranscription) return;

    vm.isPostProcessing = true;
    vm.postProcessingStartedAutomatically = startedAutomatically;
    vm.postProcessingProgress = 0;
    vm.postProcessingAggregateProgress = 0;
    vm.postProcessingStage = 'queued';
    vm.activePostProcessingMeetingId = workOwnerId;
    this.processingMeetingIds = tracks.map((t) => t.meetingId);
    this.completedMeetingIds.clear();
    this.partialStartedSources.clear();
    vm.postProcessingSourceTotal = tracks.length;
    vm.postProcessingSourceIndex = 0;
    this.aggregateTotalSeconds = this.matchingMembers(this.processingMeetingIds).reduce((sum, m) => sum + (m.durationSeconds ?? 0), 0);
    this.completedTrackSeconds = 0;
    this.isGroupedReloadRun = isGroupedReloadRun;
    this.sourceStartOffsets = isGroupedReloadRun ? {} : this.computeSourceStartOffsets(this.processingMeetingIds);
    const sourceInfo = tracks.length > 1 ? ` (${tracks.length} audio sources)` : '';
    vm.postProcessingMessage = operation === 'both' ? `Starting transcript tools${sourceInfo}...` : operation === 'transcribe' ? `Starting transcript improvement${sourceInfo}...` : `Starting speaker labeling${sourceInfo}...`;

    for (const [ordinal, track] of tracks.entries()) {
      vm.postProcessingSourceIndex = ordinal + 1;
      try {
        const response = await this.api.requestRaw('POST', `/meetings/${encodeURIComponent(track.meetingId)}/post-process`, { model: vm.postProcessingModel, operation }, {}, 60_000);
        if (response.status !== 200) throw new Error(`Failed to start post-processing for ${audioSourceDisplayName(track.source)}`);
        await this.receivePostProcessingProgress(track);
      } catch (err) {
        if (this.session.isDisposed) return;
        vm.postProcessingMessage = `Error updating transcript for ${audioSourceDisplayName(track.source)}: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
    if (this.session.isDisposed) return;

    vm.isPostProcessing = false;
    vm.postProcessingAggregateProgress = 1;
    vm.postProcessingMessage = 'Transcript tools complete for all sources';
    vm.postProcessingStartedAutomatically = false;
    vm.activePostProcessingMeetingId = null;
    this.processingMeetingIds = [];
    this.completedMeetingIds.clear();
    this.partialStartedSources.clear();
    this.aggregateTotalSeconds = 0;
    this.completedTrackSeconds = 0;
    this.currentTrackDurationSeconds = 0;
    this.isGroupedReloadRun = false;
    vm.postProcessingSourceIndex = 0;
    vm.postProcessingSourceTotal = 0;

    if (isGroupedReloadRun && groupedReloadMeetingId !== null && vm.selectedMeetingId === groupedReloadMeetingId && !vm.isRecording) {
      await this.history.selectMeeting(groupedReloadMeetingId);
    }
    if (autoAnalyzeOnCompletion && autoAnalyzeTiming === 'after' && workOwnerId === (vm.selectedMeetingId ?? this.session.currentMeetingId)) {
      await this.runAutoAnalyze();
    }
  }

  /** `runAutoAnalyze`: the session's automation modes and instructions. */
  async runAutoAnalyze(): Promise<void> {
    const vm = this.session.vm;
    const modes = vm.sessionAutoAnalyzeModes.filter(isAnalysisMode);
    if (modes.length === 0) {
      vm.analysisStartedAutomatically = false;
      return;
    }
    vm.analysisStartedAutomatically = true;
    vm.selectedAnalysisModes = [...new Set(modes)];
    vm.analysisCustomInstructions = vm.sessionAutoAnalyzeCustomInstructions;
    await this.analysis.startMeetingAnalysis();
  }

  /** `connectPostProcessingWebSocket` plus its receive loop: resolves when the track completes, errors, or the socket drops. */
  private receivePostProcessingProgress(track: Track): Promise<void> {
    this.currentProcessingSource = track.source;
    this.currentTrackDurationSeconds = this.matchingMembers([track.meetingId])[0]?.durationSeconds ?? 0;
    const token = this.deps.getHostToken();
    const url = `ws://127.0.0.1:${this.deps.getPort()}/meetings/${encodeURIComponent(track.meetingId)}/post-process/status`;
    return new Promise((resolve) => {
      const socket = new WebSocket(url, token ? ['basil.v1', `basil.token.${token}`] : ['basil.v1']);
      this.socket = socket;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (this.socket === socket) this.socket = null;
        socket.close();
        resolve();
      };
      socket.addEventListener('message', (event) => {
        let json: JsonRecord;
        try {
          json = asRecord(JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data as ArrayBuffer).toString('utf-8')));
        } catch {
          return;
        }
        if (this.session.isDisposed) return finish();
        if (this.handlePostProcessingMessage(json) || !this.session.vm.isPostProcessing) finish();
      });
      const dropped = () => {
        if (settled) return;
        if (!this.session.isDisposed) {
          const vm = this.session.vm;
          vm.isPostProcessing = false;
          vm.postProcessingStartedAutomatically = false;
          vm.activePostProcessingMeetingId = null;
        }
        finish();
      };
      socket.addEventListener('close', dropped);
      socket.addEventListener('error', dropped);
    });
  }

  /** `handlePostProcessingMessage`; true when this track's socket is done. */
  private handlePostProcessingMessage(json: JsonRecord): boolean {
    const vm = this.session.vm;
    const type = str(json.type);
    if (type === 'progress') {
      vm.postProcessingProgress = num(json.overall_progress);
      const stage = str(json.stage);
      vm.postProcessingStage = stage;
      vm.postProcessingMessage = str(json.message);
      vm.postProcessingETA = num(json.eta_seconds);
      const trackCurrent = num(json.current_time);
      const trackTotal = num(json.total_time);
      if (this.aggregateTotalSeconds > 0) {
        vm.postProcessingCurrentTime = Math.min(this.completedTrackSeconds + trackCurrent, this.aggregateTotalSeconds);
        vm.postProcessingTotalTime = this.aggregateTotalSeconds;
      } else {
        vm.postProcessingCurrentTime = trackCurrent;
        vm.postProcessingTotalTime = trackTotal;
      }
      vm.postProcessingAggregateProgress = aggregateProgress(this.completedTrackSeconds, trackCurrent, this.aggregateTotalSeconds, vm.postProcessingAggregateProgress, vm.postProcessingProgress);
      if (stage === 'diarization' || stage === 'merging') vm.hasTranscription = true;
      const newSegments = json.new_segments;
      if (this.isViewingActiveJob && !this.isGroupedReloadRun && Array.isArray(newSegments) && newSegments.length > 0 && this.currentProcessingSource) {
        this.applyPartialSegments(newSegments, this.currentProcessingSource);
      }
      return false;
    }
    if (type === 'complete') {
      vm.postProcessingProgress = 1;
      const stage = str(json.stage);
      if (stage === 'complete' || stage === 'transcription') vm.hasTranscription = true;
      this.completedTrackSeconds += this.currentTrackDurationSeconds;
      if (this.aggregateTotalSeconds > 0) {
        vm.postProcessingAggregateProgress = aggregateProgress(this.completedTrackSeconds, 0, this.aggregateTotalSeconds, vm.postProcessingAggregateProgress, vm.postProcessingAggregateProgress);
      }
      const segments = asRecord(json.transcript).segments;
      if (this.isViewingActiveJob && !this.isGroupedReloadRun && Array.isArray(segments) && this.currentProcessingSource) {
        const lines = linesFromPostProcessingSegments(segments, this.currentProcessingSource, this.sourceStartOffsets[this.currentProcessingSource] ?? 0);
        if (this.currentProcessingSource === 'Microphone') vm.microphoneTranscript = lines;
        else vm.systemAudioTranscript = lines;
        this.updateCombinedTranscript();
      }
      if (this.processingMeetingIds.length > 0) {
        this.completedMeetingIds.add(this.processingMeetingIds[0]);
        const remaining = this.processingMeetingIds.length - this.completedMeetingIds.size;
        vm.postProcessingMessage = remaining > 0 ? `Completed ${this.completedMeetingIds.size}/${this.processingMeetingIds.length} sources...` : 'Transcript tools complete!';
      }
      this.currentProcessingSource = null;
      return true;
    }
    if (type === 'error') {
      vm.postProcessingMessage = `Error: ${typeof json.message === 'string' ? json.message : 'Unknown error'}`;
      vm.isPostProcessing = false;
      vm.postProcessingStartedAutomatically = false;
      vm.activePostProcessingMeetingId = null;
      return true;
    }
    return false;
  }

  private applyPartialSegments(segments: unknown[], source: AudioSource): void {
    const lines = linesFromPostProcessingSegments(segments, source, this.sourceStartOffsets[source] ?? 0);
    if (lines.length === 0) return;
    const isFirst = !this.partialStartedSources.has(source);
    this.partialStartedSources.add(source);
    const vm = this.session.vm;
    if (source === 'Microphone') vm.microphoneTranscript = isFirst ? lines : [...vm.microphoneTranscript, ...lines];
    else vm.systemAudioTranscript = isFirst ? lines : [...vm.systemAudioTranscript, ...lines];
    this.updateCombinedTranscript();
  }

  /** `applyWindowedRetranscription`: range-aware splice of one closed window. */
  private applyWindowedRetranscription(segments: unknown[], source: AudioSource, start: number, end: number): void {
    const offset = this.sourceStartOffsets[source] ?? 0;
    const lines = linesFromPostProcessingSegments(segments, source, offset);
    const vm = this.session.vm;
    vm.isApplyingWindowedRetranscription = true;
    if (source === 'Microphone') vm.microphoneTranscript = spliceByRange(vm.microphoneTranscript, lines, start + offset, end + offset);
    else vm.systemAudioTranscript = spliceByRange(vm.systemAudioTranscript, lines, start + offset, end + offset);
    this.updateCombinedTranscript();
    if (this.applyingClearTimer) clearTimeout(this.applyingClearTimer);
    this.applyingClearTimer = setTimeout(() => {
      this.applyingClearTimer = null;
      if (!this.session.isDisposed) this.session.vm.isApplyingWindowedRetranscription = false;
    }, 150);
  }

  // MARK: Preload, cadence, tail, and deferred passes

  async preloadRetranscriptionModelIfNeeded(): Promise<void> {
    const vm = this.session.vm;
    const model = vm.postProcessingModel.trim();
    if (!vm.sessionAutoRetranscribeDuringRecording || !vm.sessionLiveTranscriptionEnabled || model === '') return;
    vm.statusMessage = 'Preparing transcription model...';
    const startedAt = Date.now();
    try {
      const response = await this.api.requestRaw('POST', '/meetings/prepare-retranscription-model', { model: vm.postProcessingModel }, {}, 30_000);
      console.info(`[BasilDesktop] Retranscription model preload finished: status=${response.status} elapsed=${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
    } catch (err) {
      console.warn(`[BasilDesktop] Retranscription model preload failed; the first cadence tick will load it: ${err instanceof Error ? err.message : String(err)}`);
    }
    vm.statusMessage = 'Connecting to server...';
  }

  startRetranscribeCadence(): void {
    const vm = this.session.vm;
    if (!vm.sessionAutoRetranscribeDuringRecording) return;
    this.stopCadenceTimer();
    this.checkpoints.clear();
    this.windowInFlight = false;
    const interval = Math.max(1, vm.sessionRetranscribeWindowSeconds);
    const pollMs = Math.max(5, Math.min(30, interval / 4)) * 1000;
    const generation = ++this.cadenceGeneration;
    const tick = async () => {
      if (generation !== this.cadenceGeneration || this.session.isDisposed || !this.session.vm.isRecording) return;
      await this.runRetranscribeCadenceTickIfDue();
      if (generation === this.cadenceGeneration) this.cadenceTimer = setTimeout(() => void tick(), pollMs);
    };
    this.cadenceTimer = setTimeout(() => void tick(), pollMs);
  }

  private stopCadenceTimer(): void {
    this.cadenceGeneration += 1;
    if (this.cadenceTimer) clearTimeout(this.cadenceTimer);
    this.cadenceTimer = null;
  }

  /** Leaves the checkpoints so the on-stop tail knows where the cadence left off. */
  stopRetranscribeCadence(): void {
    this.stopCadenceTimer();
    this.windowInFlight = false;
    if (!this.session.isDisposed) this.session.vm.windowRetranscriptionStatus = null;
  }

  clearRetranscribeCheckpoints(): void {
    this.checkpoints.clear();
  }

  private async runRetranscribeCadenceTickIfDue(): Promise<void> {
    const vm = this.session.vm;
    if (this.windowInFlight || !this.deps.hasRecordingStarted() || vm.isCapturePaused || !vm.sessionLiveTranscriptionEnabled || vm.postProcessingModel === '') return;
    const elapsed = this.deps.elapsedSeconds();
    const interval = Math.max(1, vm.sessionRetranscribeWindowSeconds);
    for (const track of this.liveTracks()) {
      const last = this.checkpoints.get(track.meetingId) ?? 0;
      const boundary = nextCheckpointEnd(elapsed, interval, last);
      if (boundary === null) continue;
      this.windowInFlight = true;
      const succeeded = await this.retranscribeWindow(track.meetingId, track.source, last, boundary);
      this.windowInFlight = false;
      if (succeeded) this.checkpoints.set(track.meetingId, boundary);
    }
  }

  /** `performOnStopTailRetranscription`: waits up to 10 s for an execution model, then upgrades each track's tail and marks it complete. */
  private async performOnStopTailRetranscription(): Promise<boolean> {
    const vm = this.session.vm;
    if (!this.deps.hasRecordingStarted()) return false;
    if (vm.postProcessingModel === '') {
      let available = false;
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        console.info(`[BasilDesktop] No post-processing model available yet at recording stop; retrying (${attempt}/5)`);
        await sleep(2000);
        if (vm.postProcessingModel !== '') {
          available = true;
          break;
        }
      }
      if (!available) {
        console.error('[BasilDesktop] Skipping on-stop transcript improvement: no post-processing model became available after 10s. This meeting will remain marked incomplete until reopened with a model available.');
        vm.postProcessingMessage = 'Transcript improvement skipped - no local model available';
        return false;
      }
    }
    const total = this.deps.elapsedSeconds();
    const tracks = this.liveTracks();
    vm.isPostProcessing = true;
    vm.postProcessingStartedAutomatically = true;
    vm.activePostProcessingMeetingId = vm.selectedMeetingId ?? tracks[0]?.meetingId ?? null;
    vm.postProcessingMessage = 'Finishing transcript improvement...';
    let completedAll = tracks.length > 0;
    for (const track of tracks) {
      const window = planOnStopWindow(true, this.checkpoints.get(track.meetingId) ?? 0, total);
      const didTail = window.end <= window.start ? true : await this.retranscribeWindow(track.meetingId, track.source, window.start, window.end);
      if (!didTail) {
        completedAll = false;
        continue;
      }
      if (!(await this.markWindowedRetranscriptionComplete(track.meetingId))) completedAll = false;
    }
    vm.isPostProcessing = false;
    vm.postProcessingStartedAutomatically = false;
    vm.activePostProcessingMeetingId = null;
    vm.postProcessingMessage = completedAll ? 'Transcript tools complete for all sources' : 'Transcript improvement did not complete for all sources';
    return completedAll;
  }

  private setWindowStatus(status: WindowRetranscriptionStatus): void {
    this.session.vm.windowRetranscriptionStatus = status;
  }

  private scheduleWindowStatusClear(id: string): void {
    setTimeout(() => {
      if (!this.session.isDisposed && this.session.vm.windowRetranscriptionStatus?.id === id) this.session.vm.windowRetranscriptionStatus = null;
    }, 2000);
  }

  /** `retranscribeWindow`: re-transcribes `[start, end)` for one track and splices it in. */
  private async retranscribeWindow(meetingId: string, source: AudioSource, start: number, end: number): Promise<boolean> {
    if (end <= start) return false;
    const name = audioSourceDisplayName(source);
    const id = randomUUID();
    const status = (phase: WindowRetranscriptionStatus['phase'], message: string) => this.setWindowStatus({ id, source, start, end, phase, message });
    try {
      status('running', `Improving ${name} transcript...`);
      const response = await this.api.requestRaw('POST', `/meetings/${encodeURIComponent(meetingId)}/retranscribe-window`, { model: this.session.vm.postProcessingModel, start_seconds: start, end_seconds: end, live: true }, {}, 60_000);
      if (this.session.isDisposed) return false;
      if (response.status !== 200) {
        console.error(`[BasilDesktop] Window re-transcription failed (HTTP ${response.status}) for ${name} [${start}, ${end})`);
        status('failed', `Could not improve ${name} transcript`);
        this.scheduleWindowStatusClear(id);
        return false;
      }
      const segments = asRecord(response.data).segments;
      if (!Array.isArray(segments)) {
        status('failed', `Could not read improved ${name} transcript`);
        this.scheduleWindowStatusClear(id);
        return false;
      }
      status('applying', `Updating ${name} transcript...`);
      this.applyWindowedRetranscription(segments, source, start, end);
      status('completed', `Improved ${name} transcript`);
      this.scheduleWindowStatusClear(id);
      return true;
    } catch (err) {
      if (this.session.isDisposed) return false;
      console.error(`[BasilDesktop] Error re-transcribing window for ${name} [${start}, ${end}): ${err instanceof Error ? err.message : String(err)}`);
      const failedId = randomUUID();
      this.setWindowStatus({ id: failedId, source, start, end, phase: 'failed', message: `Could not improve ${name} transcript` });
      this.scheduleWindowStatusClear(failedId);
      return false;
    }
  }

  private async markWindowedRetranscriptionComplete(meetingId: string): Promise<boolean> {
    try {
      const response = await this.api.requestRaw('POST', `/meetings/${encodeURIComponent(meetingId)}/complete-windowed-retranscription`, undefined, {}, 60_000);
      if (response.status === 200) return true;
      console.error(`[BasilDesktop] Could not mark completed iterative retranscription for ${meetingId} (HTTP ${response.status})`);
    } catch (err) {
      console.error(`[BasilDesktop] Could not mark completed iterative retranscription for ${meetingId}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return false;
  }

  /** `attemptDeferredTailRetranscription`: a reopened meeting left unimproved gets its whole range re-transcribed. */
  async attemptDeferredTailRetranscription(meetingId: string, source: AudioSource, durationSeconds: number): Promise<boolean> {
    if (this.session.vm.postProcessingModel === '' || durationSeconds <= 0) return false;
    console.info(`[BasilDesktop] Resuming incomplete transcript improvement for ${audioSourceDisplayName(source)} meeting ${meetingId} on reopen`);
    if (!(await this.retranscribeWindow(meetingId, source, 0, durationSeconds))) return false;
    return this.markWindowedRetranscriptionComplete(meetingId);
  }

  /** `triggerStopAutomationIfNeeded`. */
  triggerStopAutomationIfNeeded(forceRetranscribe: boolean): void {
    const vm = this.session.vm;
    const autoRetranscribe = (vm.sessionAutoRetranscribeOnStop || forceRetranscribe) && vm.hasRecordedAudio;
    if (forceRetranscribe && vm.sessionAutoAnalyzeOnComplete) vm.sessionAutoAnalyzeTiming = 'after';
    const plan = postProcessingPlan(autoRetranscribe, vm.sessionAutoAnalyzeOnComplete, vm.sessionAutoAnalyzeTiming);
    if (plan.length === 0) return;
    const cadenceRan = vm.sessionAutoRetranscribeDuringRecording && [...this.checkpoints.values()].some((value) => value > 0);
    const finishedSessionId = vm.sessionId;
    const finishedMeetingIds = new Set(this.liveTracks().map((t) => t.meetingId));
    void (async () => {
      let didRetranscribe = false;
      for (const step of plan) {
        if (this.session.isDisposed) return;
        if (step === 'analyze') {
          if (didRetranscribe) continue;
          await this.runAutoAnalyze();
          continue;
        }
        if (cadenceRan) {
          vm.postProcessingStartedAutomatically = true;
          if (await this.performOnStopTailRetranscription()) await this.reloadJustFinishedMeeting(finishedSessionId, finishedMeetingIds);
          if (vm.sessionAutoAnalyzeOnComplete && vm.sessionAutoAnalyzeTiming === 'after') await this.runAutoAnalyze();
        } else {
          await this.startPostProcessing('transcribe', true);
        }
        didRetranscribe = true;
      }
    })();
  }

  /** `reloadJustFinishedMeetingAfterTailRetranscription`. */
  private async reloadJustFinishedMeeting(sessionId: string | null, meetingIds: Set<string>): Promise<void> {
    const vm = this.session.vm;
    if (meetingIds.size === 0 || vm.isRecording || !vm.isViewingPastMeeting) return;
    await this.history.loadMeetingHistory();
    const selected = vm.selectedMeetingId;
    if (vm.isRecording || !vm.isViewingPastMeeting || selected === null) return;
    const representative = sessionId !== null ? vm.meetings.find((m) => m.sessionId === sessionId) : undefined;
    if (!meetingIds.has(selected) && representative?.id !== selected) return;
    await this.history.selectMeeting(typeof representative?.id === 'string' ? representative.id : selected);
  }
}
