/** Pure pieces of `AudioFileUploadViewModel` and `AudioFileUploadBridgeController`. */

export interface AudioFileUploadState {
  selectedFilePath: string | null;
  fileSize: string | null;
  fileDuration: number | null;
  description: string;
  selectedLanguage: string;
  isUploading: boolean;
  uploadStatus: string;
  transcriptionResult: string | null;
  showError: boolean;
  errorMessage: string;
}

export function initialUploadState(): AudioFileUploadState {
  return {
    selectedFilePath: null,
    fileSize: null,
    fileDuration: null,
    description: '',
    selectedLanguage: 'auto',
    isUploading: false,
    uploadStatus: 'Preparing upload...',
    transcriptionResult: null,
    showError: false,
    errorMessage: '',
  };
}

const grouped = (value: number, fractionDigits: number) =>
  value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: fractionDigits });

/** `ByteCountFormatter` with `[.useMB, .useKB]` and `.file`: decimal units, whole kilobytes, megabytes to one place, halves rounded up. */
export function formatFileSize(bytes: number): string {
  if (bytes <= 0) return 'Zero KB';
  const kilobytes = Math.floor((bytes + 500) / 1000);
  if (kilobytes < 1000) return `${grouped(kilobytes, 0)} KB`;
  const tenthsOfMegabytes = Math.floor((bytes + 50_000) / 100_000);
  return `${grouped(tenthsOfMegabytes / 10, 1)} MB`;
}

/** `DateComponentsFormatter` with hours, minutes, and seconds, abbreviated: whole units, zero units dropped, nil for no duration. */
export function formatDuration(seconds: number | null): string | null {
  if (seconds === null || !(seconds > 0)) return null;
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const remainder = whole % 60;
  const parts = [hours ? `${hours}h` : '', minutes ? `${minutes}m` : '', remainder ? `${remainder}s` : ''].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : '0s';
}

/** `buildSnapshotPayload`. */
export function uploadSnapshotPayload(state: AudioFileUploadState): Record<string, unknown> {
  const path = state.selectedFilePath;
  return {
    hasSelectedFile: path !== null,
    selectedFileName: path === null ? null : path.split(/[\\/]/).pop() ?? path,
    fileSizeDisplay: state.fileSize,
    fileDurationDisplay: formatDuration(state.fileDuration),
    description: state.description,
    selectedLanguage: state.selectedLanguage,
    isUploading: state.isUploading,
    uploadStatus: state.uploadStatus,
    transcriptionResult: state.transcriptionResult,
    canUpload: path !== null,
    errorMessage: state.showError ? state.errorMessage : null,
  };
}

/** `mimeTypeForFileExtension`. */
export function audioMimeType(extension: string): string {
  switch (extension.toLowerCase()) {
    case 'mp3':
      return 'audio/mpeg';
    case 'wav':
      return 'audio/wav';
    case 'm4a':
      return 'audio/m4a';
    case 'aac':
      return 'audio/aac';
    case 'flac':
      return 'audio/flac';
    case 'ogg':
      return 'audio/ogg';
    default:
      return 'application/octet-stream';
  }
}

/** `afinfo`'s duration line, which reads the same estimate `AVAsset` loads. */
export function parseAfinfoDuration(output: string): number | null {
  for (const line of output.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('estimated duration:')) continue;
    const value = Number.parseFloat(trimmed.slice('estimated duration:'.length));
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

/** The text `uploadFile` shows: the response's `text` field, or the whole body when it is not that JSON. */
export function transcriptionFromResponse(body: string): string {
  try {
    const parsed = JSON.parse(body) as { text?: unknown };
    if (parsed && typeof parsed === 'object' && typeof parsed.text === 'string') return parsed.text;
  } catch {
    return body;
  }
  return body;
}
