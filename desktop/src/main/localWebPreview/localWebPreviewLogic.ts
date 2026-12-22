import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PREVIEW_FILE_SCHEME = 'basil-preview-file';
const MAX_CONSOLE_EVIDENCE_CHARS = 8000;
const MAX_CONSOLE_EVIDENCE_MESSAGES = 200;

/** The `openLocalWebPreview` bridge message the result widget and the Home board send. */
export interface LocalWebPreviewRequest {
  mode: string;
  targetUrl: string;
  artifactId: string;
  agentTaskId: string;
  rootTaskId?: string;
  canonicalPath?: string;
  sessionId?: string;
  displayName?: string;
}

/** The Swift handlers' guard: the four required fields must be strings, the rest are optional strings. */
export function parseLocalWebPreviewRequest(body: Record<string, unknown>): LocalWebPreviewRequest | null {
  const { mode, targetUrl, artifactId, agentTaskId } = body;
  if (typeof mode !== 'string' || typeof targetUrl !== 'string' || typeof artifactId !== 'string' || typeof agentTaskId !== 'string') {
    return null;
  }
  const optional = (key: string): Record<string, string> => (typeof body[key] === 'string' ? { [key]: body[key] as string } : {});
  return {
    mode,
    targetUrl,
    artifactId,
    agentTaskId,
    ...optional('rootTaskId'),
    ...optional('canonicalPath'),
    ...optional('sessionId'),
    ...optional('displayName'),
  };
}

/** `allowsLocalPreviewNavigation`: static previews may move only within their folder's scheme, dev-server previews only on loopback HTTP. */
export function allowsLocalPreviewNavigation(rawUrl: string, mode: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol === `${PREVIEW_FILE_SCHEME}:`) return mode === 'static';
  return mode === 'devServer' && url.protocol === 'http:' && url.hostname === '127.0.0.1';
}

/** In-document frames the page builds itself (an earlier version renders through `srcdoc`) load nothing from outside. */
export function isInlineFrameDocument(rawUrl: string): boolean {
  return rawUrl === 'about:blank' || rawUrl === 'about:srcdoc';
}

/** The window title: the display name, else the target URL's last path component, else "Local Web Preview". */
export function previewWindowTitle(request: Pick<LocalWebPreviewRequest, 'displayName' | 'targetUrl'>): string {
  if (request.displayName !== undefined) return request.displayName;
  try {
    const segments = new URL(request.targetUrl).pathname.split('/');
    const last = segments[segments.length - 1] ?? '';
    return last ? decodeURIComponent(last) : request.targetUrl.endsWith('/') ? '/' : 'Local Web Preview';
  } catch {
    return 'Local Web Preview';
  }
}

/** For a static `file:` target, the folder the scheme may serve and the file's name inside it. */
export function staticPreviewSource(request: Pick<LocalWebPreviewRequest, 'mode' | 'targetUrl'>): { directory: string; filename: string } | null {
  if (request.mode !== 'static') return null;
  let filePath: string;
  try {
    const url = new URL(request.targetUrl);
    if (url.protocol !== 'file:') return null;
    filePath = fileURLToPath(url);
  } catch {
    return null;
  }
  return { directory: path.dirname(filePath), filename: path.basename(filePath) };
}

/** The in-scheme URL of a static preview's file. `host` stands in for Swift's per-window handler: each window's folder is reached through its own unguessable host. */
export function previewFileUrl(host: string, filename: string): string {
  return `${PREVIEW_FILE_SCHEME}://${host}/${encodeURIComponent(filename)}`;
}

/** `LocalPreviewFileSchemeHandler`: the requested path resolved inside the allowed folder, or null when it escapes it. */
export function resolvePreviewFilePath(allowedDirectory: string, requestPathname: string): string | null {
  let relative: string;
  try {
    relative = decodeURIComponent(requestPathname).replace(/^\/+|\/+$/g, '');
  } catch {
    return null;
  }
  if (relative.includes('\0')) return null;
  const root = path.resolve(allowedDirectory);
  const candidate = path.resolve(root, relative);
  if (candidate === root || candidate.startsWith(root + path.sep) || root === path.sep) return candidate;
  return null;
}

const PREVIEW_MIME_TYPES: Record<string, string> = {
  css: 'text/css',
  html: 'text/html',
  htm: 'text/html',
  js: 'text/javascript',
  mjs: 'text/javascript',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  svg: 'image/svg+xml',
  webp: 'image/webp',
};

/** The scheme handler's content type, which always carries `charset=utf-8` as Swift's does. */
export function previewContentType(filePath: string): string {
  const extension = path.extname(filePath).slice(1).toLowerCase();
  return `${PREVIEW_MIME_TYPES[extension] ?? 'application/octet-stream'}; charset=utf-8`;
}

/** `sendInit()`'s config: optional fields appear only when they are non-empty. */
export function previewInitConfig(
  request: LocalWebPreviewRequest,
  previewContentUrl: string | null,
  port: number,
  theme: unknown,
  fonts: unknown,
): Record<string, unknown> {
  const config: Record<string, unknown> = {
    mode: request.mode,
    targetUrl: request.targetUrl,
    artifactId: request.artifactId,
    agentTaskId: request.agentTaskId,
    theme,
    fonts,
  };
  if (request.rootTaskId) config.rootTaskId = request.rootTaskId;
  if (request.canonicalPath) config.canonicalPath = request.canonicalPath;
  if (request.displayName) config.displayName = request.displayName;
  if (request.sessionId) config.sessionId = request.sessionId;
  if (previewContentUrl) config.previewContentUrl = previewContentUrl;
  config.port = port;
  config.wsUrl = `ws://localhost:${port}/ws`;
  return config;
}

/** The console tail a preview keeps for the agent: at most 200 lines and 8,000 characters, and a line that would overflow is dropped. */
export class ConsoleEvidence {
  private tail = '';
  private count = 0;

  append(level: string, message: string): boolean {
    if (this.count >= MAX_CONSOLE_EVIDENCE_MESSAGES) return false;
    const line = `[${level.toUpperCase()}] ${message}\n`;
    if (this.tail.length + line.length > MAX_CONSOLE_EVIDENCE_CHARS) return false;
    this.tail += line;
    this.count += 1;
    return true;
  }

  get text(): string {
    return this.tail;
  }
}

/** Swift's injected hook records `console.log`, `console.warn`, and `console.error` under those names. */
export function consoleEvidenceLevel(level: 'info' | 'warning' | 'error' | 'debug'): string {
  if (level === 'warning') return 'warn';
  if (level === 'error') return 'error';
  return 'log';
}

/** `screenshotsDirectory()`: `$BASIL_DATA_DIR` when set, else `~/.basil/data`, under `local_web_preview/screenshots`. */
export function previewScreenshotsDirectory(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  const dataDirectory = env.BASIL_DATA_DIR ? env.BASIL_DATA_DIR : path.join(home, '.basil', 'data');
  return path.join(dataDirectory, 'local_web_preview', 'screenshots');
}

/** The backend route `stopLocalPreviewSessionOnClose()` posts to. */
export function stopSessionRoute(agentTaskId: string, artifactId: string, sessionId: string): string {
  const encode = (value: string) => encodeURIComponent(value);
  return `/api/v1/agent-tasks/${encode(agentTaskId)}/artifacts/${encode(artifactId)}/local-preview/sessions/${encode(sessionId)}/stop`;
}
