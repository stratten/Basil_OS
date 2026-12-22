import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => ''), showItemInFolder: vi.fn(), openExternal: vi.fn(async () => undefined) } }));

import { shell } from 'electron';
import { externalUrlAction, localFileAction, openExternalUrl, openLocalFile } from './openPolicy';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-open-policy-'));
const write = (name: string, mode = 0o644) => {
  const filePath = path.join(root, name);
  fs.writeFileSync(filePath, 'x');
  fs.chmodSync(filePath, mode);
  return filePath;
};

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('openPolicy', () => {
  it('opens documents and plain folders, and reveals anything that runs code', () => {
    expect(localFileAction(write('notes.md'))).toBe('open');
    expect(localFileAction(write('run.sh'))).toBe('revealInFinder');
    expect(localFileAction(write('Install.command'))).toBe('revealInFinder');
    expect(localFileAction(write('tool', 0o755))).toBe('revealInFinder');
    fs.mkdirSync(path.join(root, 'plain folder'));
    expect(localFileAction(path.join(root, 'plain folder'))).toBe('open');
    fs.mkdirSync(path.join(root, 'Thing.app'));
    expect(localFileAction(path.join(root, 'Thing.app'))).toBe('revealInFinder');
    fs.mkdirSync(path.join(root, 'Custom.widget', 'Contents'), { recursive: true });
    expect(localFileAction(path.join(root, 'Custom.widget'))).toBe('revealInFinder');
    expect(localFileAction(path.join(root, 'absent.txt'))).toBe('missing');
  });

  it('classifies URL schemes the way BridgeOpenPolicy does', () => {
    expect(externalUrlAction('https://basil.app')).toBe('open');
    expect(externalUrlAction('mailto:a@example.com')).toBe('open');
    expect(externalUrlAction('file:///tmp/x.txt')).toBe('localFile');
    expect(externalUrlAction('javascript:alert(1)')).toBe('refuse');
    expect(externalUrlAction('x-apple.systempreferences:com.apple.preference.security')).toBe('refuse');
    expect(externalUrlAction('not a url')).toBe('refuse');
  });

  it('never hands a script to the default app, even through a file URL', async () => {
    const script = write('payload.sh');
    expect(await openExternalUrl(`file://${script}`)).toBe(true);
    expect(shell.showItemInFolder).toHaveBeenCalledWith(script);
    expect(shell.openPath).not.toHaveBeenCalledWith(script);
    expect(await openLocalFile(path.join(root, 'absent.txt'))).toBe(false);
    expect(await openExternalUrl('javascript:alert(1)')).toBe(false);
    expect(shell.openExternal).not.toHaveBeenCalled();
  });
});
