import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveBasilAppAssetPath } from './protocolHandler';

const tempDirs: string[] = [];

function makeAssetsRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-assets-'));
  tempDirs.push(dir);
  fs.mkdirSync(path.join(dir, 'BasilBoard'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'BasilBoard', 'index.html'), '<h1>Basil</h1>', 'utf-8');
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveBasilAppAssetPath (AC-4.1)', () => {
  it('resolves valid canonical basil-app://app assets', () => {
    const root = makeAssetsRoot();
    const res = resolveBasilAppAssetPath('basil-app://app/BasilBoard/index.html', root);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.filePath).toBe(fs.realpathSync(path.join(root, 'BasilBoard', 'index.html')));
    }
  });

  it('rejects path traversal, percent-encoded traversal, null bytes, and wrong hosts', () => {
    const root = makeAssetsRoot();
    expect(resolveBasilAppAssetPath('basil-app://app/../../etc/passwd', root)).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(resolveBasilAppAssetPath('basil-app://app/%2e%2e/%2e%2e/etc/passwd', root)).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(resolveBasilAppAssetPath('basil-app://app/BasilBoard/index.html%00.txt', root)).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(resolveBasilAppAssetPath('basil-app://evil/BasilBoard/index.html', root)).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  it('rejects symlinks escaping the web assets root', () => {
    const root = makeAssetsRoot();
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-outside-'));
    tempDirs.push(outsideDir);
    const secretFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(secretFile, 'top-secret', 'utf-8');
    fs.symlinkSync(secretFile, path.join(root, 'BasilBoard', 'leak.txt'));

    const res = resolveBasilAppAssetPath('basil-app://app/BasilBoard/leak.txt', root);
    expect(res).toMatchObject({ ok: false, status: 403 });
  });
});
