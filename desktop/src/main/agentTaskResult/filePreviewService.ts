import fs from 'node:fs';
import path from 'node:path';

export type ElectronFilePreviewKind =
  | 'pdf'
  | 'image'
  | 'markdown'
  | 'csv'
  | 'html'
  | 'code'
  | 'text'
  | 'unsupported';

export interface ElectronFilePreviewPayload {
  requestId: string;
  path: string;
  name: string;
  kind: ElectronFilePreviewKind;
  content?: string;
  dataUrl?: string;
  error?: string;
}

const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_BINARY_BYTES = 25 * 1024 * 1024;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
};

const CODE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.swift', '.rs', '.go',
  '.java', '.kt', '.c', '.cc', '.cpp', '.h', '.hpp', '.cs', '.rb', '.php',
  '.sh', '.bash', '.zsh', '.ps1', '.sql', '.json', '.yaml', '.yml', '.toml',
  '.xml', '.css', '.scss', '.less', '.ini', '.env', '.dockerfile',
]);

export function resolveFilePreviewKind(filePath: string): ElectronFilePreviewKind {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ext in IMAGE_MIME_BY_EXT) return 'image';
  if (ext === '.md' || ext === '.markdown' || ext === '.mdx') return 'markdown';
  if (ext === '.csv' || ext === '.tsv') return 'csv';
  if (ext === '.html' || ext === '.htm') return 'html';
  if (CODE_EXTENSIONS.has(ext)) return 'code';
  if (ext === '.txt' || ext === '.log' || ext === '.rst' || ext === '') return 'text';
  return 'unsupported';
}

export function buildFilePreviewPayload(requestId: string, rawPath: string): ElectronFilePreviewPayload {
  const resolvedPath = path.resolve(rawPath);
  const name = path.basename(resolvedPath);
  const kind = resolveFilePreviewKind(resolvedPath);

  if (!fs.existsSync(resolvedPath)) {
    return { requestId, path: resolvedPath, name, kind: 'unsupported', error: 'The file could not be found.' };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolvedPath);
  } catch (err) {
    return {
      requestId,
      path: resolvedPath,
      name,
      kind: 'unsupported',
      error: err instanceof Error ? err.message : 'Unable to inspect file.',
    };
  }

  if (stat.isDirectory()) {
    return { requestId, path: resolvedPath, name, kind: 'unsupported', error: 'Folders cannot be previewed here.' };
  }

  if (kind === 'pdf') {
    if (stat.size > MAX_BINARY_BYTES) {
      return { requestId, path: resolvedPath, name, kind: 'unsupported', error: 'PDF exceeds preview size limit.' };
    }
    try {
      const base64 = fs.readFileSync(resolvedPath).toString('base64');
      return {
        requestId,
        path: resolvedPath,
        name,
        kind: 'pdf',
        dataUrl: `data:application/pdf;base64,${base64}`,
      };
    } catch (err) {
      return {
        requestId,
        path: resolvedPath,
        name,
        kind: 'unsupported',
        error: err instanceof Error ? err.message : 'Unable to read PDF file.',
      };
    }
  }

  if (kind === 'image') {
    if (stat.size > MAX_BINARY_BYTES) {
      return { requestId, path: resolvedPath, name, kind: 'unsupported', error: 'Image exceeds preview size limit.' };
    }
    try {
      const ext = path.extname(resolvedPath).toLowerCase();
      const mime = IMAGE_MIME_BY_EXT[ext] ?? 'application/octet-stream';
      const base64 = fs.readFileSync(resolvedPath).toString('base64');
      return {
        requestId,
        path: resolvedPath,
        name,
        kind: 'image',
        dataUrl: `data:${mime};base64,${base64}`,
      };
    } catch (err) {
      return {
        requestId,
        path: resolvedPath,
        name,
        kind: 'unsupported',
        error: err instanceof Error ? err.message : 'Unable to read image file.',
      };
    }
  }

  if (kind === 'unsupported') {
    return { requestId, path: resolvedPath, name, kind: 'unsupported' };
  }

  if (stat.size > MAX_TEXT_BYTES) {
    return {
      requestId,
      path: resolvedPath,
      name,
      kind: 'unsupported',
      error: 'File is too large for inline text preview.',
    };
  }

  try {
    const content = fs.readFileSync(resolvedPath, 'utf-8');
    return { requestId, path: resolvedPath, name, kind, content };
  } catch (err) {
    return {
      requestId,
      path: resolvedPath,
      name,
      kind: 'unsupported',
      error: err instanceof Error ? err.message : 'Unable to read file as UTF-8 text.',
    };
  }
}

export class FilePreviewService {
  private readonly watchers = new Map<string, fs.FSWatcher>();

  previewFile(
    requestId: string,
    filePath: string,
    onUpdated: (payload: ElectronFilePreviewPayload) => void,
  ): ElectronFilePreviewPayload {
    this.clearPreview(requestId);
    const payload = buildFilePreviewPayload(requestId, filePath);
    if (!payload.error && payload.kind !== 'unsupported') {
      try {
        let debounceTimer: ReturnType<typeof setTimeout> | null = null;
        const watcher = fs.watch(payload.path, () => {
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            onUpdated(buildFilePreviewPayload(requestId, payload.path));
          }, 120);
        });
        this.watchers.set(requestId, watcher);
      } catch {
        // Watching is best-effort on filesystems without inotify/FSEvents support
      }
    }
    return payload;
  }

  clearPreview(requestId: string): void {
    const watcher = this.watchers.get(requestId);
    if (watcher) {
      watcher.close();
      this.watchers.delete(requestId);
    }
  }

  checkAvailability(paths: string[]): string[] {
    return paths.filter((candidate) => {
      try {
        return typeof candidate === 'string' && candidate.length > 0 && fs.existsSync(candidate);
      } catch {
        return false;
      }
    });
  }

  dispose(): void {
    for (const watcher of this.watchers.values()) {
      watcher.close();
    }
    this.watchers.clear();
  }
}
