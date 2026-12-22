import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** `WindowCaptureService.CaptureResult`. */
export interface CaptureResult {
  success: boolean;
  imagePath: string | null;
  appName: string;
  windowTitle: string;
  bundleIdentifier: string | null;
  policySkipped: boolean;
  error: string | null;
  perceptualHash: string | null;
}

export function captureSuccess(imagePath: string, appName: string, windowTitle: string, bundleIdentifier: string | null, perceptualHash: string | null): CaptureResult {
  return { success: true, imagePath, appName, windowTitle, bundleIdentifier, policySkipped: false, error: null, perceptualHash };
}

export function captureFailure(appName: string, windowTitle: string, error: string, bundleIdentifier: string | null = null): CaptureResult {
  return { success: false, imagePath: null, appName, windowTitle, bundleIdentifier, policySkipped: false, error, perceptualHash: null };
}

function captureSkipped(appName: string, bundleIdentifier: string, reason: string): CaptureResult {
  return { success: false, imagePath: null, appName, windowTitle: '', bundleIdentifier, policySkipped: true, error: reason, perceptualHash: null };
}

/** `AudioAppNameResolver.parentBundleID`: strips trailing helper components such as `com.google.Chrome.helper`. */
export function parentBundleId(bundleId: string): string {
  const parts = bundleId.split('.');
  while (parts.length > 0 && parts[parts.length - 1].toLowerCase().includes('helper')) parts.pop();
  const joined = parts.join('.');
  return joined === '' ? bundleId : joined;
}

/** `WindowCaptureService.automaticCaptureExcludedBundleIDs`. */
export function automaticCaptureExcludedBundleIds(captureReason: string, rawBundleIds: unknown[]): Set<string> {
  if (captureReason !== 'automatic activity capture') return new Set();
  const byKey = new Map<string, string>();
  for (const raw of rawBundleIds) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (trimmed === '') continue;
    const parent = parentBundleId(trimmed);
    const key = parent.toLowerCase();
    if (!byKey.has(key)) byKey.set(key, parent);
  }
  return new Set(byKey.values());
}

export function escapedAppleScriptString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

const APPLE_SCRIPT_TEMPLATE = `tell application "System Events"
    set frontProcess to first process whose frontmost is true
    set frontAppName to name of frontProcess

    set frontBundleID to "unknown"
    try
        set frontBundleID to bundle identifier of frontProcess
    end try

    set excludedBundleIDs to __EXCLUDED_BUNDLE_IDS__
    ignoring case
        if excludedBundleIDs contains frontBundleID then
            return frontAppName & "||" & frontBundleID & "|policy_skip:excluded_app"
        end if
    end ignoring

    if (count of windows of frontProcess) is 0 then
        return frontAppName & "|No Window|" & frontBundleID & "|no_capture"
    end if

    set frontWindow to window 1 of frontProcess
    set winTitle to "Unknown"
    try
        set winTitle to name of frontWindow
    on error errMsg
    end try

    if winTitle is missing value then
        set winTitle to "Unknown"
    end if

    set AppleScript's text item delimiters to "|"
    set winTitleParts to every text item of winTitle
    set AppleScript's text item delimiters to "⎮"
    set winTitle to winTitleParts as string
    set AppleScript's text item delimiters to ""

    try
        set windowPosition to position of frontWindow
        set windowSize to size of frontWindow

        set xPos to item 1 of windowPosition
        set yPos to item 2 of windowPosition
        set winWidth to item 1 of windowSize
        set winHeight to item 2 of windowSize

        set timestamp to do shell script "/bin/date +%Y%m%d_%H%M%S"
        set tempDir to POSIX path of (path to home folder) & "/.basil/data/temp/"
        do shell script "/bin/mkdir -p " & quoted form of tempDir
        set capturePath to tempDir & "capture_" & timestamp & ".png"

        set captureCmd to "screencapture -x -R " & xPos & "," & yPos & "," & winWidth & "," & winHeight & " " & quoted form of capturePath

        try
            set captureResult to do shell script captureCmd & " 2>&1"
            delay 0.2

            try
                set fileExists to do shell script "[ -f " & quoted form of capturePath & " ] && echo 'true' || echo 'false'"
                if fileExists is "true" then
                    set fileSize to do shell script "/usr/bin/stat -f%z " & quoted form of capturePath
                    if (fileSize as integer) < 1000 then
                        return frontAppName & "|" & winTitle & "|" & frontBundleID & "|error: screen recording permission likely denied - captured file too small (" & fileSize & " bytes)"
                    else
                        return frontAppName & "|" & winTitle & "|" & frontBundleID & "|" & capturePath
                    end if
                else
                    return frontAppName & "|" & winTitle & "|" & frontBundleID & "|error: capture file not created, screencapture output: " & captureResult
                end if
            on error fileCheckErr
                return frontAppName & "|" & winTitle & "|" & frontBundleID & "|error: file check failed: " & fileCheckErr
            end try

        on error captureErr
            if captureErr contains "authorization" or captureErr contains "permission" or captureErr contains "denied" then
                return frontAppName & "|" & winTitle & "|" & frontBundleID & "|error: screen recording permission denied - " & captureErr
            else
                return frontAppName & "|" & winTitle & "|" & frontBundleID & "|error: screencapture failed: " & captureErr
            end if
        end try

    on error errMsg
        return frontAppName & "|" & winTitle & "|" & frontBundleID & "|error: window region capture failed: " & errMsg
    end try
end tell`;

/** `WindowCaptureService.makeAppleScript`. */
export function makeAppleScript(excludedBundleIds: Set<string>): string {
  const sorted = [...excludedBundleIds].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  const literal = sorted.length === 0 ? '{}' : `{${sorted.map((id) => `"${escapedAppleScriptString(id)}"`).join(', ')}}`;
  return APPLE_SCRIPT_TEMPLATE.replace('__EXCLUDED_BUNDLE_IDS__', literal);
}

export type ProcessOutcome = { kind: 'output'; text: string } | { kind: 'unavailable'; reason: string } | { kind: 'failed'; message: string };

/** `WindowCaptureProcessRunner.classify`. */
export function classifyOsascript(status: number, stdout: string, stderr: string): ProcessOutcome {
  const output = stdout.trim();
  const errorText = stderr.trim();
  if (status === 0) return output === '' ? { kind: 'failed', message: 'AppleScript returned no output' } : { kind: 'output', text: output };
  if (errorText.includes('(-1743)') || errorText.includes('(-25211)')) {
    return { kind: 'unavailable', reason: `osascript was denied by macOS privacy controls: ${errorText}` };
  }
  return { kind: 'failed', message: `AppleScript execution failed: ${errorText === '' ? `exit status ${status}` : errorText}` };
}

/** `WindowCaptureProcessRunner.defaultTimeoutSeconds`, a safety bound; completion is detected from process exit. */
const OSASCRIPT_TIMEOUT_MS = 10_000;

function runOsascript(script: string): Promise<ProcessOutcome> {
  return new Promise((resolve) => {
    let child;
    try {
      child = execFile('/usr/bin/osascript', ['-e', script], { timeout: OSASCRIPT_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
        const err = error as (NodeJS.ErrnoException & { killed?: boolean; signal?: string; code?: number | string }) | null;
        if (err?.killed || err?.signal === 'SIGTERM') {
          resolve({ kind: 'failed', message: `AppleScript timed out after ${OSASCRIPT_TIMEOUT_MS / 1000} seconds` });
          return;
        }
        if (err && typeof err.code === 'string') {
          resolve({ kind: 'unavailable', reason: `osascript could not be launched: ${err.message}` });
          return;
        }
        resolve(classifyOsascript(err ? Number(err.code ?? 1) : 0, String(stdout), String(stderr)));
      });
    } catch (error) {
      resolve({ kind: 'unavailable', reason: `osascript could not be launched: ${(error as Error).message}` });
      return;
    }
    child.stdin?.end();
  });
}

export interface WindowCaptureDeps {
  /** 9×8 dHash of an image file (`PerceptualHashService.differenceHash`). */
  differenceHash: (imagePath: string) => string | null;
  openScreenRecordingSettings: () => void;
  now?: () => number;
}

export function captureTempDirectory(): string {
  return path.join(os.homedir(), '.basil', 'data', 'temp');
}

function fileSize(filePath: string): number | null {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return null;
  }
}

function runScreencapture(args: string[]): Promise<{ status: number; stderr: string } | { launchError: string }> {
  return new Promise((resolve) => {
    try {
      execFile('/usr/sbin/screencapture', args, (error, _stdout, stderr) => {
        const err = error as (NodeJS.ErrnoException & { code?: number | string }) | null;
        if (err && typeof err.code === 'string') resolve({ launchError: err.message });
        else resolve({ status: err ? Number(err.code ?? 1) : 0, stderr: String(stderr).trim() });
      }).stdin?.end();
    } catch (error) {
      resolve({ launchError: (error as Error).message });
    }
  });
}

let regionCaptureInProgress = false;

/** `ScreenRegionCaptureService.captureSelectedRegion`: the person drags out a region; Escape or an empty file is a failure. */
export async function captureScreenRegion(): Promise<CaptureResult> {
  if (regionCaptureInProgress) return captureFailure('Unknown', 'Unknown', 'Capture already in progress');
  regionCaptureInProgress = true;
  try {
    const directory = captureTempDirectory();
    try {
      fs.mkdirSync(directory, { recursive: true });
    } catch (error) {
      return captureFailure('Unknown', 'Unknown', `Failed to create temp directory: ${(error as Error).message}`);
    }
    const capturePath = path.join(directory, `region_capture_${Date.now()}.png`);
    const outcome = await runScreencapture(['-i', '-s', '-x', capturePath]);
    if ('launchError' in outcome) return captureFailure('Unknown', 'Unknown', `Failed to execute screen capture: ${outcome.launchError}`);
    const size = fileSize(capturePath);
    if (outcome.status !== 0 || size === null) {
      fs.rmSync(capturePath, { force: true });
      return captureFailure('Unknown', 'Unknown', 'Region selection canceled by user');
    }
    if (size < 100) return captureFailure('Unknown', 'Unknown', 'Capture file too small - possible permission issue');
    return captureSuccess(capturePath, 'Screen Region', 'Selected Region', null, null);
  } finally {
    regionCaptureInProgress = false;
  }
}

/** `WindowCaptureService.captureActiveWindow`. The in-process `NSAppleScript` fallback has no Electron equivalent: Electron's own privacy grants are the ones `osascript` inherits as its responsible process. */
export async function captureActiveWindow(excludedBundleIds: Set<string>, deps: WindowCaptureDeps): Promise<CaptureResult> {
  const outcome = await runOsascript(makeAppleScript(excludedBundleIds));
  if (outcome.kind === 'failed') return captureFailure('Unknown', 'Unknown', outcome.message);
  if (outcome.kind === 'unavailable') return captureFailure('Unknown', 'Unknown', `AppleScript execution failed: ${outcome.reason}`);
  return parseAppleScriptOutput(outcome.text, deps);
}

/** `WindowCaptureService.parseAppleScriptOutput`. Empty fields are kept: Outlook reports an empty window title. */
export async function parseAppleScriptOutput(output: string, deps: WindowCaptureDeps): Promise<CaptureResult> {
  const first = output.indexOf('|');
  const second = first < 0 ? -1 : output.indexOf('|', first + 1);
  const third = second < 0 ? -1 : output.indexOf('|', second + 1);
  if (third < 0) return captureFailure('Unknown', 'Unknown', 'Invalid AppleScript output format');
  const appName = output.slice(0, first);
  const windowTitle = output.slice(first + 1, second);
  const bundleRaw = output.slice(second + 1, third);
  const bundleIdentifier = bundleRaw === '' ? null : bundleRaw;
  const result = output.slice(third + 1);

  if (result === 'policy_skip:excluded_app' && bundleIdentifier) return captureSkipped(appName, bundleIdentifier, 'excluded_app');

  if (result.startsWith('error:')) {
    const message = result.slice(6);
    const lowered = message.toLowerCase();
    if (lowered.includes('permission') || lowered.includes('authorization') || message.includes('too small')) {
      deps.openScreenRecordingSettings();
      return captureFailure(appName, windowTitle, 'Screen recording permission required. Please grant permission in System Settings and restart the app.', bundleIdentifier);
    }
    return captureFailure(appName, windowTitle, message, bundleIdentifier);
  }

  if (result === 'no_capture') {
    const tempDir = captureTempDirectory();
    try {
      fs.mkdirSync(tempDir, { recursive: true });
    } catch {
      // `screencapture` reports the failure below.
    }
    const fallbackPath = path.join(tempDir, `fallback_capture_${(deps.now ?? Date.now)()}.png`);
    const run = await runScreencapture(['-x', fallbackPath]);
    if ('status' in run && run.status === 0 && fs.existsSync(fallbackPath)) {
      return captureSuccess(fallbackPath, appName, windowTitle, bundleIdentifier, deps.differenceHash(fallbackPath));
    }
    return captureFailure(appName, windowTitle, 'No window available to capture and fallback failed', bundleIdentifier);
  }

  if (!fs.existsSync(result)) return captureFailure(appName, windowTitle, 'Capture file not found at expected location', bundleIdentifier);
  return captureSuccess(result, appName, windowTitle, bundleIdentifier, deps.differenceHash(result));
}

/** `PerceptualHashService.differenceHash(luminance:)`. */
export function differenceHashFromLuminance(luminance: number[]): string | null {
  if (luminance.length !== 72) return null;
  let value = 0n;
  for (let row = 0; row < 8; row += 1) {
    for (let column = 0; column < 8; column += 1) {
      value <<= 1n;
      if (luminance[row * 9 + column] > luminance[row * 9 + column + 1]) value |= 1n;
    }
  }
  return value.toString(16).padStart(16, '0');
}

function sampleCoordinate(sample: number, samples: number, sourceLength: number): number {
  if (sourceLength <= 1) return 0;
  return Math.round((sample * (sourceLength - 1)) / (samples - 1));
}

/** `PerceptualHashService.differenceHash(imagePath:)` over a decoded BGRA bitmap. */
export function differenceHashFromBitmap(bgra: Buffer, width: number, height: number): string | null {
  if (width <= 0 || height <= 0 || bgra.length < width * height * 4) return null;
  const luminance: number[] = [];
  for (let row = 0; row < 8; row += 1) {
    for (let column = 0; column < 9; column += 1) {
      const x = sampleCoordinate(column, 9, width);
      const y = sampleCoordinate(row, 8, height);
      const offset = (y * width + x) * 4;
      const blue = bgra[offset] / 255;
      const green = bgra[offset + 1] / 255;
      const red = bgra[offset + 2] / 255;
      luminance.push(Math.floor((0.299 * red + 0.587 * green + 0.114 * blue) * 255));
    }
  }
  return differenceHashFromLuminance(luminance);
}

/** `BrowserWindowCaptureTarget`. Bounds use the top-left global origin that both browser AppleScript `bounds` and `kCGWindowBounds` use. */
export interface BrowserWindowCaptureTarget {
  ownerName: string;
  bounds: { x: number; y: number; width: number; height: number };
  title: string | null;
}

/** `BrowserWindowCaptureTarget(payload:)`. A malformed target falls back to the ordinary active-window capture. */
export function browserWindowCaptureTarget(payload: unknown): BrowserWindowCaptureTarget | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  const ownerName = record.owner_name;
  const bounds = record.bounds as Record<string, unknown> | undefined;
  if (typeof ownerName !== 'string' || ownerName.trim() === '' || !bounds || typeof bounds !== 'object') return null;
  const [x, y, width, height] = [bounds.x, bounds.y, bounds.width, bounds.height];
  if (![x, y, width, height].every((value) => typeof value === 'number' && Number.isFinite(value))) return null;
  if ((width as number) <= 0 || (height as number) <= 0) return null;
  return { ownerName, bounds: { x: x as number, y: y as number, width: width as number, height: height as number }, title: typeof record.title === 'string' ? record.title : null };
}

export interface BrowserWindowCandidate {
  windowId: number;
  ownerName: string;
  bundleId: string | null;
  title: string;
  bounds: { x: number; y: number; width: number; height: number };
  layer: number;
}

/** `BrowserWindowCaptureService.boundsTolerance`. */
const BOUNDS_TOLERANCE = 6;

function boundsAgree(a: BrowserWindowCandidate['bounds'], b: BrowserWindowCandidate['bounds']): boolean {
  return Math.abs(a.x - b.x) <= BOUNDS_TOLERANCE && Math.abs(a.y - b.y) <= BOUNDS_TOLERANCE && Math.abs(a.width - b.width) <= BOUNDS_TOLERANCE && Math.abs(a.height - b.height) <= BOUNDS_TOLERANCE;
}

export type BrowserMatch = { kind: 'matched'; candidate: BrowserWindowCandidate } | { kind: 'noWindow' } | { kind: 'ambiguous'; count: number };

/** `BrowserWindowCaptureService.match`. */
export function matchBrowserWindow(target: BrowserWindowCaptureTarget, candidates: BrowserWindowCandidate[]): BrowserMatch {
  const owner = target.ownerName.toLowerCase();
  const sameFrame = candidates.filter((c) => c.layer === 0 && c.ownerName.toLowerCase() === owner && boundsAgree(c.bounds, target.bounds));
  if (sameFrame.length === 0) return { kind: 'noWindow' };
  if (sameFrame.length === 1) return { kind: 'matched', candidate: sameFrame[0] };
  const title = (target.title ?? '').trim().toLowerCase();
  if (title !== '') {
    const titled = sameFrame.filter((c) => c.title.toLowerCase().includes(title));
    if (titled.length === 1) return { kind: 'matched', candidate: titled[0] };
    if (titled.length > 1) return { kind: 'ambiguous', count: titled.length };
  }
  return { kind: 'ambiguous', count: sameFrame.length };
}

/** `BrowserWindowCaptureService.capture`. The browser is never activated or raised: `screencapture -l` renders the window itself. */
export async function captureBrowserWindow(target: BrowserWindowCaptureTarget, candidates: BrowserWindowCandidate[], deps: WindowCaptureDeps): Promise<CaptureResult> {
  const match = matchBrowserWindow(target, candidates);
  if (match.kind === 'noWindow') {
    return captureFailure(target.ownerName, target.title ?? '', 'The Basil automation window was not found on screen. It may be minimized or on another Space.');
  }
  if (match.kind === 'ambiguous') {
    return captureFailure(target.ownerName, target.title ?? '', `${match.count} ${target.ownerName} windows share the automation window's frame, so the correct one could not be chosen.`);
  }
  const candidate = match.candidate;
  const imagePath = path.join(captureTempDirectory(), `browser_capture_${(deps.now ?? Date.now)()}.png`);
  try {
    fs.mkdirSync(path.dirname(imagePath), { recursive: true });
  } catch (error) {
    return captureFailure(candidate.ownerName, candidate.title, `Could not create the capture folder: ${(error as Error).message}`, candidate.bundleId);
  }
  const run = await runScreencapture(['-x', '-o', '-l', String(candidate.windowId), imagePath]);
  let failure: string | null = null;
  if ('launchError' in run) failure = `screencapture could not be launched: ${run.launchError}`;
  else if (run.status !== 0) failure = run.stderr === '' ? `screencapture exited with status ${run.status}` : `screencapture failed: ${run.stderr}`;
  else {
    const size = fileSize(imagePath) ?? 0;
    if (size < 1000) failure = `Screen recording permission likely denied: the captured window image was only ${size} bytes.`;
  }
  if (failure) return captureFailure(candidate.ownerName, candidate.title, failure, candidate.bundleId);
  return captureSuccess(imagePath, candidate.ownerName, candidate.title, candidate.bundleId, deps.differenceHash(imagePath));
}
