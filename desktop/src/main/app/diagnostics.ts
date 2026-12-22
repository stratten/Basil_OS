import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BackendApiClient } from '../backend/backendApiClient';
import type { HostDefaults } from '../hostDefaults';

/** The key the Swift client stores the opt-in under; the Electron host keeps it in its own defaults file. */
export const DIAGNOSTIC_LOGGING_DEFAULTS_KEY = 'DesktopLoggingEnabled';
export const DIAGNOSTIC_LOGGING_BACKEND_ENV = 'BASIL_DESKTOP_DEBUG_LOGGING';
export const DIAGNOSTIC_LOG_FOLDER_NAME = 'BasilDebugLogs';
export const DIAGNOSTIC_LOG_RETENTION_DAYS = 14;

export function diagnosticLogFolder(desktopDir: string = path.join(os.homedir(), 'Desktop')): string {
  return path.join(desktopDir, DIAGNOSTIC_LOG_FOLDER_NAME);
}

/** The backend's environment: the flag is added only while logging is on, and an inherited one is removed when it is off. */
export function backendDiagnosticEnvironment(base: NodeJS.ProcessEnv, enabled: boolean): NodeJS.ProcessEnv {
  const environment = { ...base };
  if (enabled) environment[DIAGNOSTIC_LOGGING_BACKEND_ENV] = '1';
  else delete environment[DIAGNOSTIC_LOGGING_BACKEND_ENV];
  return environment;
}

/** Deletes `Basil_` logs and samples older than the retention period; nothing else in the folder is touched, which matches the backend's pruning. */
export function pruneOldDiagnosticLogs(directory: string, olderThanDays = DIAGNOSTIC_LOG_RETENTION_DAYS, now = Date.now()): number {
  const cutoff = now - olderThanDays * 86_400_000;
  let entries: string[];
  try {
    entries = fs.readdirSync(directory);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of entries) {
    if (!name.startsWith('Basil_') || !(name.endsWith('.log') || name.endsWith('.txt'))) continue;
    const entryPath = path.join(directory, name);
    try {
      const stats = fs.statSync(entryPath);
      if (!stats.isFile() || stats.mtimeMs >= cutoff) continue;
      fs.rmSync(entryPath);
      removed += 1;
    } catch {
      continue;
    }
  }
  return removed;
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

function fileTimestamp(date: Date): string {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function entryTimestamp(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

type ConsoleMethod = 'log' | 'info' | 'warn' | 'error' | 'debug';
const CONSOLE_METHODS: ConsoleMethod[] = ['log', 'info', 'warn', 'error', 'debug'];

/** Port of `DesktopLogger`: while on, every console line of this run is also written to a per-run file in the Desktop log folder. */
export class DiagnosticLogging {
  private readonly sessionId = randomUUID().slice(0, 8);
  private fd: number | null = null;
  private originals: Partial<Record<ConsoleMethod, (...args: unknown[]) => void>> = {};

  constructor(
    private readonly defaults: HostDefaults,
    private readonly appVersion: string,
    private readonly osVersion: string,
    private readonly folder: string = diagnosticLogFolder(),
  ) {
    if (this.preference()) this.enable();
  }

  preference(): boolean {
    return this.defaults.getBoolean(DIAGNOSTIC_LOGGING_DEFAULTS_KEY, false);
  }

  get isEnabled(): boolean {
    return this.fd !== null;
  }

  get logFolder(): string {
    return this.folder;
  }

  enable(): void {
    if (this.isEnabled) return;
    try {
      fs.mkdirSync(this.folder, { recursive: true });
      pruneOldDiagnosticLogs(this.folder);
      const now = new Date();
      const filePath = path.join(this.folder, `Basil_${fileTimestamp(now)}_${this.sessionId}.log`);
      this.fd = fs.openSync(filePath, 'a');
      this.write(
        [
          '=====================================',
          'BASIL DEBUG LOG SESSION',
          '=====================================',
          `Session ID: ${this.sessionId}`,
          `Started: ${entryTimestamp(now)}`,
          `App Version: ${this.appVersion}`,
          `macOS Version: ${this.osVersion}`,
          '=====================================',
          '',
        ].join('\n'),
        false,
      );
      this.defaults.set(DIAGNOSTIC_LOGGING_DEFAULTS_KEY, true);
      this.intercept();
      this.write('Desktop logging enabled');
    } catch (error) {
      this.fd = null;
      // eslint-disable-next-line no-console
      console.error('[BasilDesktop] Failed to enable desktop logging:', error instanceof Error ? error.message : String(error));
    }
  }

  disable(): void {
    if (!this.isEnabled) return;
    this.write('Desktop logging disabled');
    this.restore();
    try {
      fs.closeSync(this.fd as number);
    } catch {
      // The file is already gone or closed.
    }
    this.fd = null;
    this.defaults.set(DIAGNOSTIC_LOGGING_DEFAULTS_KEY, false);
  }

  /** Shows the log folder, creating it first so the button works before the first log is written. */
  revealFolder(showItemInFolder: (fullPath: string) => void): void {
    try {
      fs.mkdirSync(this.folder, { recursive: true });
    } catch {
      // Revealing a missing folder still opens Finder at the Desktop.
    }
    showItemInFolder(this.folder);
  }

  private write(message: string, stamped = true): void {
    if (this.fd === null) return;
    const line = stamped ? `[${entryTimestamp(new Date())}] ${message}\n` : `${message}\n`;
    try {
      fs.writeSync(this.fd, line);
    } catch {
      // A full disk or removed folder must not break logging to the console.
    }
  }

  private intercept(): void {
    for (const method of CONSOLE_METHODS) {
      const original = console[method].bind(console) as (...args: unknown[]) => void;
      this.originals[method] = original;
      console[method] = (...args: unknown[]) => {
        original(...args);
        this.write(`[${method.toUpperCase()}] ${args.map((arg) => (typeof arg === 'string' ? arg : safeStringify(arg))).join(' ')}`);
      };
    }
  }

  private restore(): void {
    for (const method of CONSOLE_METHODS) {
      const original = this.originals[method];
      if (original) console[method] = original;
    }
    this.originals = {};
  }
}

function safeStringify(value: unknown): string {
  if (value instanceof Error) return value.stack ?? value.message;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export const SUPPORT_EMAIL_ADDRESS = 'stratten@basil.ac';
export const ISSUE_REPOSITORY_PATH = '/stratten/Basil_OS/issues/new';
export const FALLBACK_ISSUE_URL = 'https://github.com/stratten/Basil_OS/issues/new';

export interface ProblemReportBody {
  source: string;
  detail: string | null;
  app_version: string;
  macos_version: string;
}

export interface ProblemReportResult {
  bundlePath: string;
  issueUrl: string;
  logExcerptAvailable: boolean;
}

export function makeProblemReportBody(source: string, detail: string | null, appVersion: string, macosVersion: string): ProblemReportBody {
  const trimmed = detail?.trim() ?? '';
  return { source, detail: trimmed ? trimmed : null, app_version: appVersion, macos_version: macosVersion };
}

/** Only a GitHub new-issue link for this repository is accepted, so an unexpected backend value falls back to the plain new-issue page. */
export function issueUrlToOpen(result: ProblemReportResult | null): string {
  if (!result) return FALLBACK_ISSUE_URL;
  try {
    const url = new URL(result.issueUrl);
    if (url.protocol === 'https:' && url.hostname.toLowerCase() === 'github.com' && url.pathname === ISSUE_REPOSITORY_PATH) return result.issueUrl;
  } catch {
    // Falls through to the plain page.
  }
  return FALLBACK_ISSUE_URL;
}

/** The name of the system file manager, as the person sees it on this platform. */
export function fileManagerName(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return 'Finder';
  if (platform === 'win32') return 'File Explorer';
  return 'Files';
}

/** How a dialog refers to the machine: only a Mac is called a Mac. */
export function thisMachine(platform: NodeJS.Platform = process.platform): string {
  return platform === 'darwin' ? 'this Mac' : 'this computer';
}

/** The operating system line sent with a problem report, for example "macOS 15.1", "Windows 10.0.22631", or "Linux 6.8.0". */
export function operatingSystemLabel(platform: NodeJS.Platform, release: string): string {
  if (platform === 'darwin') return `macOS ${release}`;
  if (platform === 'win32') return `Windows ${release}`;
  return `Linux ${release}`;
}

export function problemReportEmailBody(body: ProblemReportBody, bundleFileName: string | null, platform: NodeJS.Platform = process.platform): string {
  const lines = ['What happened, in your own words:', '', '', '---', `Basil version: ${body.app_version}`, `System: ${body.macos_version}`, `Reported from: ${body.source}`];
  if (body.detail) lines.push(`Detail: ${body.detail}`);
  lines.push(
    bundleFileName
      ? `Diagnostics: please attach ${bundleFileName} from the ${fileManagerName(platform)} window Basil opened.`
      : 'Diagnostics: Basil could not save a diagnostics bundle, so there is nothing to attach.',
  );
  return lines.join('\n');
}

/** Everything but letters, digits, and `-._~` is percent-encoded, so `&`, `+`, `=`, and line breaks cannot break the mailto query. */
function encodeMailtoValue(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function problemReportMailtoUrl(body: ProblemReportBody, bundleFileName: string | null, platform: NodeJS.Platform = process.platform): string {
  const subject = encodeMailtoValue(`Basil problem report (version ${body.app_version})`);
  return `mailto:${SUPPORT_EMAIL_ADDRESS}?subject=${subject}&body=${encodeMailtoValue(problemReportEmailBody(body, bundleFileName, platform))}`;
}

export function parseProblemReportResult(raw: unknown): ProblemReportResult | null {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  if (typeof record.bundle_path !== 'string' || typeof record.issue_url !== 'string' || typeof record.log_excerpt_available !== 'boolean') return null;
  return { bundlePath: record.bundle_path, issueUrl: record.issue_url, logExcerptAvailable: record.log_excerpt_available };
}

export interface ProblemReportDeps {
  api: BackendApiClient;
  appVersion: string;
  macosVersion: string;
  /** Returns the index of the clicked button. */
  showMessageBox: (options: { type: 'info' | 'warning'; message: string; detail: string; buttons: string[]; cancelId: number }) => Promise<number>;
  showItemInFolder: (fullPath: string) => void;
  openExternal: (url: string) => Promise<boolean>;
  copyText: (text: string) => void;
}

/** Port of `ProblemReportService`: nothing is uploaded; the person attaches the bundle if they choose. */
export class ProblemReporter {
  constructor(private readonly deps: ProblemReportDeps) {}

  /** The one Report a Problem entry point. It asks where the report goes before anything is written, so canceling leaves no bundle behind. */
  async reportChoosingDestination(source: string, detail: string | null): Promise<void> {
    const response = await this.deps.showMessageBox({
      type: 'info',
      message: 'Report a problem',
      detail: `Basil saves a diagnostics bundle on ${thisMachine()} and shows it in ${fileManagerName()}. Choose where the report goes. Nothing is sent until you send the email or submit the issue.`,
      buttons: ['Email', 'GitHub Issue', 'Cancel'],
      cancelId: 2,
    });
    if (response === 0) await this.report(source, detail, true, 'email');
    else if (response === 1) await this.report(source, detail, true, 'githubIssue');
  }

  async report(source: string, detail: string | null, openReport = true, destination: 'email' | 'githubIssue' = 'email'): Promise<void> {
    const body = makeProblemReportBody(source, detail, this.deps.appVersion, this.deps.macosVersion);
    let result: ProblemReportResult | null = null;
    try {
      result = parseProblemReportResult(await this.deps.api.postJson<unknown>('/diagnostics/problem-report', body, 60_000));
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[ProblemReport] Could not build the diagnostics bundle:', error instanceof Error ? error.message : String(error));
    }
    if (!result && !openReport) {
      await this.deps.showMessageBox({ type: 'warning', message: "Basil couldn't save the diagnostics bundle", detail: 'Please try again, or use Report a Problem from the Basil menu.', buttons: ['OK'], cancelId: 0 });
    }
    if (result && fs.existsSync(result.bundlePath)) this.deps.showItemInFolder(result.bundlePath);
    if (!openReport) return;
    if (destination === 'githubIssue') {
      await this.deps.openExternal(issueUrlToOpen(result));
      return;
    }
    const opened = await this.deps.openExternal(problemReportMailtoUrl(body, result ? path.basename(result.bundlePath) : null));
    if (!opened) await this.offerReportWithoutMailApp();
  }

  private async offerReportWithoutMailApp(): Promise<void> {
    const response = await this.deps.showMessageBox({
      type: 'info',
      message: "Basil couldn't open your mail app",
      detail: `Email ${SUPPORT_EMAIL_ADDRESS} and attach the diagnostics bundle from the ${fileManagerName()} window, or report it on GitHub instead.`,
      buttons: ['Report on GitHub', 'Copy Email Address', 'Cancel'],
      cancelId: 2,
    });
    if (response === 0) await this.deps.openExternal(FALLBACK_ISSUE_URL);
    else if (response === 1) this.deps.copyText(SUPPORT_EMAIL_ADDRESS);
  }
}
