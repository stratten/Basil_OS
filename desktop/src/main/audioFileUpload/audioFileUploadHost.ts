import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserWindow, OpenDialogOptions } from 'electron';
import type { BackendApiClient } from '../backend/backendApiClient';
import { applyTextReplacements, parseTextReplacementRules } from '../transcription/transcriptionText';
import type { WindowManager } from '../windows/windowManager';
import {
  audioMimeType,
  formatFileSize,
  initialUploadState,
  parseAfinfoDuration,
  transcriptionFromResponse,
  uploadSnapshotPayload,
  type AudioFileUploadState,
} from './audioFileUploadLogic';

const WINDOW_KIND = 'audioFileUpload';
const EVENT_GLOBAL = 'window.basilAudioFileUpload && window.basilAudioFileUpload.onEvent';
const PROTOCOL_VERSION = 1;
const UPLOAD_TIMEOUT_MS = 300_000;
const DURATION_TIMEOUT_MS = 5_000;
/** `supportedTypes`: audiovisual content plus the named audio formats. */
const PICKER_EXTENSIONS = ['mp3', 'wav', 'm4a', 'aac', 'flac', 'aif', 'aiff', 'aifc', 'caf', 'mp4', 'm4v', 'mov', '3gp', 'amr'];

export interface AudioFileUploadHostDeps {
  windowManager: WindowManager;
  api: Pick<BackendApiClient, 'getJson' | 'postMultipartText'>;
  getTheme: () => Record<string, unknown>;
  getFonts: () => unknown;
  showOpenDialog: (parent: BrowserWindow, options: OpenDialogOptions) => Promise<{ canceled: boolean; filePaths: string[] }>;
  writeClipboard: (text: string) => void;
}

interface UploadWindow {
  state: AudioFileUploadState;
  revision: number;
  sentSnapshot: boolean;
  lastSignature: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}

/** `connectionFailed(from:)`'s `URLError` text for a loopback request. */
function connectionMessage(error: unknown): string {
  if ((error as { name?: unknown })?.name === 'AbortError') return 'The request timed out.';
  const code = (error as { cause?: { code?: unknown } })?.cause?.code;
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET') return 'Could not connect to the server.';
  return error instanceof Error ? error.message : String(error);
}

/** Cocoa's text for a file `Data(contentsOf:)` could not read. */
function fileReadMessage(error: unknown, filePath: string): string {
  const name = path.basename(filePath);
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === 'ENOENT') return `The file “${name}” couldn’t be opened because there is no such file.`;
  if (code === 'EACCES' || code === 'EPERM') return `The file “${name}” couldn’t be opened because you don’t have permission to view it.`;
  return error instanceof Error ? error.message : String(error);
}

/** Port of `AudioFileUploadWindowController`, `AudioFileUploadBridgeController`, and `AudioFileUploadViewModel`: each show opens its own window. */
export class AudioFileUploadHost {
  private readonly windows = new Map<string, UploadWindow>();

  constructor(private readonly deps: AudioFileUploadHostDeps) {
    deps.windowManager.onPresentationClosed((windowId) => {
      const entry = this.windows.get(windowId);
      if (entry?.timer) clearTimeout(entry.timer);
      this.windows.delete(windowId);
    });
  }

  show(): void {
    const record = this.deps.windowManager.openOrFocus(WINDOW_KIND);
    this.windows.set(record.windowId, { state: initialUploadState(), revision: 0, sentSnapshot: false, lastSignature: null, timer: null });
  }

  refreshAppearance(): void {
    for (const windowId of this.windows.keys()) this.call(windowId, this.initEvent());
  }

  handleMessage(windowId: string, body: Record<string, unknown>): void {
    const entry = this.windows.get(windowId);
    if (!entry) return;
    const state = entry.state;
    switch (body.type) {
      case 'reactReady':
        if (body.protocolVersion !== PROTOCOL_VERSION || entry.sentSnapshot) return;
        this.call(windowId, this.initEvent());
        this.emit(windowId, true);
        return;
      case 'selectAudioFile':
        void this.presentOpenPanel(windowId);
        return;
      case 'clearSelectedFile':
        state.selectedFilePath = null;
        break;
      case 'setDescription':
        if (typeof body.value !== 'string') return;
        state.description = body.value;
        break;
      case 'setLanguage':
        if (typeof body.value !== 'string') return;
        state.selectedLanguage = body.value;
        break;
      case 'upload':
        void this.upload(windowId);
        return;
      case 'copyTranscriptionResult':
        if (state.transcriptionResult !== null) void this.copyResult(state.transcriptionResult);
        return;
      case 'dismissError':
        state.showError = false;
        state.errorMessage = '';
        break;
      case 'cancel':
        this.deps.windowManager.applyVerb(windowId, 'close');
        return;
      case 'minimize':
        this.deps.windowManager.minimizeWindow(windowId);
        return;
      case 'collapse':
        this.deps.windowManager.setCollapsed(windowId, true);
        return;
      case 'expand':
        this.deps.windowManager.setCollapsed(windowId, false, undefined, { fallbackExpandedSize: { width: 600, height: 560 } });
        return;
      default:
        return;
    }
    this.changed(windowId);
  }

  private initEvent(): Record<string, unknown> {
    return { type: 'init', protocolVersion: PROTOCOL_VERSION, theme: { ...this.deps.getTheme(), fonts: this.deps.getFonts() } };
  }

  /** The view model's `objectWillChange`, debounced 16 ms. */
  private changed(windowId: string): void {
    const entry = this.windows.get(windowId);
    if (!entry || entry.timer) return;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      this.emit(windowId, false);
    }, 16);
  }

  private emit(windowId: string, force: boolean): void {
    const entry = this.windows.get(windowId);
    if (!entry) return;
    const payload = uploadSnapshotPayload(entry.state);
    const signature = JSON.stringify(payload);
    if (!force && signature === entry.lastSignature) return;
    entry.lastSignature = signature;
    entry.revision += 1;
    const type = force || !entry.sentSnapshot ? 'snapshot' : 'delta';
    entry.sentSnapshot = true;
    this.call(windowId, { ...payload, type, revision: entry.revision, protocolVersion: PROTOCOL_VERSION });
  }

  private call(windowId: string, event: Record<string, unknown>): void {
    this.deps.windowManager.callWindowGlobal(windowId, EVENT_GLOBAL, [event]);
  }

  private async presentOpenPanel(windowId: string): Promise<void> {
    const win = this.deps.windowManager.getRecord(windowId)?.browserWindow;
    if (!win || win.isDestroyed()) return;
    const result = await this.deps.showOpenDialog(win, {
      title: 'Select Audio File',
      buttonLabel: 'Select',
      properties: ['openFile'],
      filters: [{ name: 'Audio', extensions: PICKER_EXTENSIONS }],
    });
    const filePath = result.filePaths[0];
    const entry = this.windows.get(windowId);
    if (result.canceled || !filePath || !entry) return;
    entry.state.selectedFilePath = filePath;
    this.changed(windowId);
    this.loadFileDetails(windowId, filePath);
  }

  /** `loadFileDetails`: the size now, the duration when it loads, given up after five seconds. */
  private loadFileDetails(windowId: string, filePath: string): void {
    const entry = this.windows.get(windowId);
    if (!entry) return;
    try {
      entry.state.fileSize = formatFileSize(fs.statSync(filePath).size);
      this.changed(windowId);
    } catch {
      // Swift logs the failure and keeps the previous size.
    }
    if (process.platform !== 'darwin') return;
    execFile('/usr/bin/afinfo', [filePath], { timeout: DURATION_TIMEOUT_MS }, (error, stdout) => {
      const current = this.windows.get(windowId);
      if (error || !current) return;
      const seconds = parseAfinfoDuration(stdout);
      if (seconds === null) return;
      current.state.fileDuration = seconds;
      this.changed(windowId);
    });
  }

  /** `uploadFile` and `handleUploadError`. */
  private async upload(windowId: string): Promise<void> {
    const entry = this.windows.get(windowId);
    const filePath = entry?.state.selectedFilePath;
    if (!entry || !filePath) return;
    const state = entry.state;
    Object.assign(state, { isUploading: true, uploadStatus: 'Uploading audio file...', transcriptionResult: null, showError: false, errorMessage: '' });
    this.changed(windowId);
    state.uploadStatus = 'Uploading audio file to server...';
    this.changed(windowId);

    let failure: string | null = null;
    try {
      const form = new FormData();
      form.append('language', state.selectedLanguage);
      if (state.description) form.append('description', state.description);
      let data: Buffer;
      try {
        data = await fs.promises.readFile(filePath);
      } catch (error) {
        throw Object.assign(new Error(`Failed to read audio file: ${fileReadMessage(error, filePath)}`), { connectionFailed: true });
      }
      form.append('file', new Blob([new Uint8Array(data)], { type: audioMimeType(path.extname(filePath).slice(1)) }), path.basename(filePath));
      const response = await this.deps.api.postMultipartText('/transcribe/file', form, UPLOAD_TIMEOUT_MS);
      if (response.status >= 400) {
        failure = `Server error (Status ${response.status})`;
      } else {
        state.uploadStatus = 'Processing transcription...';
        state.transcriptionResult = transcriptionFromResponse(response.text);
        state.isUploading = false;
      }
    } catch (error) {
      failure = `Connection failed: ${(error as { connectionFailed?: boolean }).connectionFailed ? (error as Error).message : connectionMessage(error)}`;
    }
    if (failure !== null) Object.assign(state, { isUploading: false, errorMessage: `Failed to upload file: ${failure}`, showError: true });
    this.changed(windowId);
  }

  /** `copyTranscriptionResult`: the text with the saved replacements applied, as the transcription widget copies it. */
  private async copyResult(text: string): Promise<void> {
    let rules: ReturnType<typeof parseTextReplacementRules> = [];
    try {
      const response = await this.deps.api.getJson<{ settings?: { text_replacements?: unknown } }>('/settings/transcription');
      rules = parseTextReplacementRules(response?.settings?.text_replacements);
    } catch {
      rules = [];
    }
    this.deps.writeClipboard(applyTextReplacements(text, rules));
  }
}
