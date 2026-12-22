import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openBackendRunLog } from './backendRunLog';

// Links need a privilege on Windows, where the stable name is documented to be optional.
const canLink = process.platform !== 'win32';

describe('openBackendRunLog', () => {
  let logsDir: string;
  beforeEach(() => {
    logsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-run-log-'));
  });
  afterEach(() => {
    fs.rmSync(logsDir, { recursive: true, force: true });
  });

  async function finish(log: ReturnType<typeof openBackendRunLog>, text?: string): Promise<void> {
    await new Promise<void>((resolve) => (text === undefined ? log.stream.end(resolve) : log.stream.end(text, resolve)));
  }

  it('names the file for the moment of the launch and writes output into it', async () => {
    const log = openBackendRunLog(logsDir, new Date(2026, 11, 17, 9, 5, 7));
    expect(path.basename(log.filePath)).toBe('backend_20261217_090507.log');
    await finish(log, 'hello backend\n');
    expect(fs.readFileSync(log.filePath, 'utf-8')).toBe('hello backend\n');
  });

  it.runIf(canLink)('keeps backend.log as a relative link to the newest launch', async () => {
    const first = openBackendRunLog(logsDir, new Date(2026, 11, 17, 9, 0, 0));
    await finish(first, 'first\n');
    const second = openBackendRunLog(logsDir, new Date(2026, 11, 17, 9, 0, 1));
    await finish(second, 'second\n');
    const link = path.join(logsDir, 'backend.log');
    expect(fs.readlinkSync(link)).toBe(path.join('backend', 'backend_20261217_090001.log'));
    expect(fs.readFileSync(link, 'utf-8')).toBe('second\n');
    expect(fs.readFileSync(first.filePath, 'utf-8')).toBe('first\n');
  });

  it.runIf(canLink)('keeps the history of an older single-file log and replaces an empty one', async () => {
    fs.writeFileSync(path.join(logsDir, 'backend.log'), 'old history\n');
    const log = openBackendRunLog(logsDir, new Date(2026, 11, 17, 9, 0, 0));
    await finish(log);
    expect(fs.readFileSync(path.join(logsDir, 'backend', 'backend_before_per_run_logs_20261217_090000.log'), 'utf-8')).toBe('old history\n');
    expect(fs.lstatSync(path.join(logsDir, 'backend.log')).isSymbolicLink()).toBe(true);

    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-run-log-empty-'));
    try {
      fs.writeFileSync(path.join(emptyDir, 'backend.log'), '');
      const next = openBackendRunLog(emptyDir, new Date(2026, 11, 17, 9, 0, 0));
      await finish(next);
      expect(fs.readdirSync(path.join(emptyDir, 'backend'))).toEqual(['backend_20261217_090000.log']);
      expect(fs.lstatSync(path.join(emptyDir, 'backend.log')).isSymbolicLink()).toBe(true);
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
