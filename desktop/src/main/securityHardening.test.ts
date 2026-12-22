import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Repository guards that keep the local security hardening wired into every window, link, and socket the Electron host creates. They replace the equivalent guards that scanned the original Swift host (one WKWebViewConfiguration factory, authorized WebSocket requests, and a single open policy).
const srcRoot = path.resolve(__dirname, '..');

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(full));
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) files.push(full);
  }
  return files;
}

const sources = new Map(sourceFiles(srcRoot).map((file) => [path.relative(srcRoot, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf-8')]));

function filesContaining(needle: string | RegExp): string[] {
  return [...sources.entries()]
    .filter(([, text]) => (typeof needle === 'string' ? text.includes(needle) : needle.test(text)))
    .map(([file]) => file)
    .sort();
}

describe('window construction', () => {
  it('creates windows and views in exactly two places', () => {
    expect(filesContaining(/new (BrowserWindow|WebContentsView)\(/)).toEqual(['main/windows/popoverHost.ts', 'main/windows/windowManager.ts']);
  });

  it('builds every managed window from the hardened options', () => {
    expect(sources.get('main/windows/windowManager.ts')).toContain('buildHardenedWindowOptions(');
    const hardened = sources.get('shared/windowOptions.ts') ?? '';
    for (const flag of ['contextIsolation: true', 'sandbox: true', 'nodeIntegration: false', 'webSecurity: true', 'allowRunningInsecureContent: false']) {
      expect(hardened, flag).toContain(flag);
    }
  });

  it('keeps the popover host on the same web preferences', () => {
    const popover = sources.get('main/windows/popoverHost.ts') ?? '';
    for (const flag of ['contextIsolation: true', 'sandbox: true', 'nodeIntegration: false', 'webSecurity: true']) {
      expect(popover, flag).toContain(flag);
    }
  });

  it('never weakens a web preference anywhere', () => {
    expect(filesContaining(/nodeIntegration:\s*true|contextIsolation:\s*false|sandbox:\s*false|webSecurity:\s*false|allowRunningInsecureContent:\s*true/)).toEqual([]);
  });

  it('guards navigation, new windows, and embedded webviews for every web contents', () => {
    const guards = sources.get('main/windows/navigationGuards.ts') ?? '';
    expect(guards).toContain('setWindowOpenHandler');
    expect(guards).toContain("'will-navigate'");
    expect(guards).toContain("'will-attach-webview'");
    expect(guards).toContain("app.on('web-contents-created'");
    expect(sources.get('main/index.ts')).toContain('installNavigationGuards(app,');
  });
});

describe('opening links and files', () => {
  it('routes opening through the open policy, except fixed system settings links', () => {
    expect(filesContaining(/shell\.(openExternal|openPath)\(/)).toEqual([
      'main/bridge/openPolicy.ts',
      'main/transcription/transcriptionWidgetAssembly.ts',
      'main/windowCapture/captureWiring.ts',
    ]);
  });

  it('only opens fixed System Settings links outside the open policy', () => {
    for (const file of ['main/transcription/transcriptionWidgetAssembly.ts', 'main/windowCapture/captureWiring.ts']) {
      const calls = [...(sources.get(file) ?? '').matchAll(/shell\.openExternal\(([^)]*)\)/g)].map((match) => match[1].trim());
      expect(calls.length, file).toBeGreaterThan(0);
      for (const argument of calls) expect(argument, file).toMatch(/^'x-apple\.systempreferences:[^']*'$/);
    }
  });
});

describe('backend sockets', () => {
  it('opens sockets in a known set of files', () => {
    expect(filesContaining('new WebSocket(')).toEqual([
      'main/backend/hostWebSocket.ts',
      'main/meeting/meetingAnalysis.ts',
      'main/meeting/meetingLiveSocket.ts',
      'main/meeting/meetingPostProcessing.ts',
      'main/voiceMode/voiceModeAssembly.ts',
    ]);
  });

  it('authenticates through the token subprotocol wherever a socket is created or its protocols are chosen', () => {
    // meetingLiveSocket and voiceModeAssembly take their protocol list from the caller, so the callers must carry the token.
    for (const file of [
      'main/backend/hostWebSocket.ts',
      'main/meeting/meetingAnalysis.ts',
      'main/meeting/meetingPostProcessing.ts',
      'main/meeting/meetingCaptureSockets.ts',
      'main/voiceMode/voiceModeSession.ts',
    ]) {
      expect(sources.get(file), file).toContain('`basil.token.${token}`');
    }
  });

  it('never puts the token in a socket URL', () => {
    expect(filesContaining(/ws:\/\/[^`'"\s]*\?[^`'"\s]*token=/)).toEqual([]);
  });
});
