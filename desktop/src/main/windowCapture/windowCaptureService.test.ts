import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  automaticCaptureExcludedBundleIds,
  browserWindowCaptureTarget,
  classifyOsascript,
  differenceHashFromBitmap,
  differenceHashFromLuminance,
  makeAppleScript,
  matchBrowserWindow,
  parentBundleId,
  parseAppleScriptOutput,
  type BrowserWindowCandidate,
} from './windowCaptureService';

const deps = () => ({ differenceHash: vi.fn(() => 'abcdabcdabcdabcd'), openScreenRecordingSettings: vi.fn() });

describe('excluded bundle ids', () => {
  it('strips helper suffixes and dedupes case-insensitively', () => {
    expect(parentBundleId('com.google.Chrome.helper')).toBe('com.google.Chrome');
    expect(parentBundleId('com.example.Helper.Renderer.helper')).toBe('com.example.Helper.Renderer');
    expect(parentBundleId('helper')).toBe('helper');
    const ids = automaticCaptureExcludedBundleIds('automatic activity capture', [' com.a.App ', 'COM.A.APP', 'com.b.App.helper', '', 3]);
    expect([...ids].sort()).toEqual(['com.a.App', 'com.b.App']);
  });

  it('applies only to automatic activity captures', () => {
    expect(automaticCaptureExcludedBundleIds('user request', ['com.a.App']).size).toBe(0);
  });

  it('injects an escaped, sorted AppleScript list', () => {
    expect(makeAppleScript(new Set())).toContain('set excludedBundleIDs to {}');
    expect(makeAppleScript(new Set(['b.x', 'a"q\\z']))).toContain('set excludedBundleIDs to {"a\\"q\\\\z", "b.x"}');
  });
});

describe('osascript classification', () => {
  it('maps exit status and privacy denials', () => {
    expect(classifyOsascript(0, ' out \n', '')).toEqual({ kind: 'output', text: 'out' });
    expect(classifyOsascript(0, '  ', '')).toEqual({ kind: 'failed', message: 'AppleScript returned no output' });
    expect(classifyOsascript(1, '', 'Not authorized (-1743)').kind).toBe('unavailable');
    expect(classifyOsascript(1, '', '')).toEqual({ kind: 'failed', message: 'AppleScript execution failed: exit status 1' });
  });
});

describe('parseAppleScriptOutput', () => {
  it('keeps an empty window title (Outlook)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-capture-'));
    const image = path.join(dir, 'capture.png');
    fs.writeFileSync(image, 'x');
    const d = deps();
    const result = await parseAppleScriptOutput(`Microsoft Outlook||com.microsoft.Outlook|${image}`, d);
    expect(result).toMatchObject({ success: true, imagePath: image, appName: 'Microsoft Outlook', windowTitle: '', bundleIdentifier: 'com.microsoft.Outlook', perceptualHash: 'abcdabcdabcdabcd' });
  });

  it('reports a policy skip, a permission error, and malformed output', async () => {
    const d = deps();
    expect(await parseAppleScriptOutput('Slack||com.tinyspeck.slackmacgap|policy_skip:excluded_app', d)).toMatchObject({ policySkipped: true, error: 'excluded_app', bundleIdentifier: 'com.tinyspeck.slackmacgap' });
    const denied = await parseAppleScriptOutput('Safari|Title|com.apple.Safari|error: screen recording permission likely denied - captured file too small (10 bytes)', d);
    expect(denied.error).toBe('Screen recording permission required. Please grant permission in System Settings and restart the app.');
    expect(d.openScreenRecordingSettings).toHaveBeenCalledOnce();
    expect(await parseAppleScriptOutput('only|two', d)).toMatchObject({ success: false, error: 'Invalid AppleScript output format' });
    expect(await parseAppleScriptOutput('App|T|id|/definitely/missing.png', d)).toMatchObject({ success: false, error: 'Capture file not found at expected location' });
  });

  it('keeps pipes after the third separator in the result field', async () => {
    const result = await parseAppleScriptOutput('App|T|id|error: screencapture failed: a|b', deps());
    expect(result.error).toBe(' screencapture failed: a|b');
  });
});

describe('difference hash', () => {
  it('sets a bit when the left pixel is brighter, row-major from the high bit', () => {
    const luminance = Array.from({ length: 72 }, (_, i) => (i % 9 === 0 ? 255 : 0));
    expect(differenceHashFromLuminance(luminance)).toBe('8080808080808080');
    expect(differenceHashFromLuminance([1, 2])).toBeNull();
  });

  it('samples a BGRA bitmap', () => {
    const width = 9;
    const height = 8;
    const bitmap = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) bitmap.fill(x === 0 ? 255 : 0, (y * width + x) * 4, (y * width + x) * 4 + 4);
    }
    expect(differenceHashFromBitmap(bitmap, width, height)).toBe('8080808080808080');
    expect(differenceHashFromBitmap(Buffer.alloc(4), 9, 8)).toBeNull();
  });
});

describe('browser window target', () => {
  const candidate = (over: Partial<BrowserWindowCandidate>): BrowserWindowCandidate => ({ windowId: 1, ownerName: 'Google Chrome', bundleId: 'com.google.Chrome', title: 'Basil', bounds: { x: 0, y: 25, width: 800, height: 600 }, layer: 0, ...over });

  it('parses only complete payloads', () => {
    expect(browserWindowCaptureTarget({ owner_name: 'Google Chrome', bounds: { x: 0, y: 25, width: 800, height: 600 }, title: 'Basil' })).toEqual({ ownerName: 'Google Chrome', bounds: { x: 0, y: 25, width: 800, height: 600 }, title: 'Basil' });
    expect(browserWindowCaptureTarget({ owner_name: ' ', bounds: { x: 0, y: 0, width: 1, height: 1 } })).toBeNull();
    expect(browserWindowCaptureTarget({ owner_name: 'X', bounds: { x: 0, y: 0, width: 0, height: 1 } })).toBeNull();
    expect(browserWindowCaptureTarget(null)).toBeNull();
  });

  it('matches by owner and frame within tolerance, then by title', () => {
    const target = { ownerName: 'google chrome', bounds: { x: 3, y: 28, width: 805, height: 596 }, title: 'Basil' };
    expect(matchBrowserWindow(target, [candidate({}), candidate({ windowId: 2, layer: 3 })])).toEqual({ kind: 'matched', candidate: candidate({}) });
    expect(matchBrowserWindow(target, [candidate({ bounds: { x: 20, y: 25, width: 800, height: 600 } })])).toEqual({ kind: 'noWindow' });
    const twins = [candidate({ windowId: 1, title: 'Basil Run' }), candidate({ windowId: 2, title: 'Other' })];
    expect(matchBrowserWindow(target, twins)).toMatchObject({ kind: 'matched', candidate: { windowId: 1 } });
    expect(matchBrowserWindow({ ...target, title: null }, twins)).toEqual({ kind: 'ambiguous', count: 2 });
  });
});
