import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// electron-updater's own parser is the contract: the manifest must load through the code that will read it.
import { findFile, parseUpdateInfo, resolveFiles } from 'electron-updater/out/providers/Provider';

const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
const script = path.join(repoRoot, 'build', 'scripts', 'generate_electron_update_manifest.sh');
const workDir = mkdtempSync(path.join(tmpdir(), 'basil-manifest-'));
afterAll(() => rmSync(workDir, { recursive: true, force: true }));

const zipBytes = Buffer.from('not really a zip, only bytes to hash');
const zipPath = path.join(workDir, 'Basil-1.4.0-arm64-mac.zip');
writeFileSync(zipPath, zipBytes);
const downloadUrl = 'https://github.com/example/basil/releases/download/v1.4.0/Basil-1.4.0-arm64-mac.zip';
const feedBase = 'https://github.com/example/basil/releases/download/update-feed';

function generate(args: string[]) {
  return spawnSync('bash', [script, ...args], { encoding: 'utf8' });
}

describe('generate_electron_update_manifest.sh', () => {
  it('writes a manifest electron-updater parses, with the zip hash, size, and absolute URL', () => {
    const output = path.join(workDir, 'latest-mac.yml');
    execFileSync('bash', [script, '--version', '1.4.0', '--zip', zipPath, '--download-url', downloadUrl, '--output', output]);
    const info = parseUpdateInfo(readFileSync(output, 'utf8'), 'latest-mac.yml', new URL(`${feedBase}/latest-mac.yml`));
    expect(info.version).toBe('1.4.0');
    const files = resolveFiles(info, new URL(`${feedBase}/`));
    expect(files).toHaveLength(1);
    expect(files[0].url.href).toBe(downloadUrl);
    expect(files[0].info.sha512).toBe(createHash('sha512').update(zipBytes).digest('base64'));
    expect(files[0].info.size).toBe(zipBytes.length);
    expect(findFile(files, 'zip', ['pkg', 'dmg'])?.url.href).toBe(downloadUrl);
  });

  it('refuses a bad version, a non-https URL, a URL without arm64, a missing zip, and a missing output', () => {
    const output = path.join(workDir, 'refused.yml');
    const base = ['--version', '1.4.0', '--zip', zipPath, '--download-url', downloadUrl, '--output', output];
    const swap = (flag: string, value: string) => base.map((entry, index) => (base[index - 1] === flag ? value : entry));
    for (const args of [
      swap('--version', 'v1.4'),
      swap('--download-url', downloadUrl.replace('https', 'http')),
      swap('--download-url', 'https://example.com/Basil.zip'),
      swap('--zip', path.join(workDir, 'missing.zip')),
      ['--version', '1.4.0', '--zip', zipPath, '--download-url', downloadUrl],
    ]) {
      const result = generate(args);
      expect(result.status).toBe(64);
      expect(result.stderr).toContain('Error:');
    }
  });
});
