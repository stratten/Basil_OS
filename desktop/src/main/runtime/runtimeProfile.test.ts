import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';

import { bootstrapRuntimeProfile, RuntimeProfile } from './runtimeProfile';

let base: string;
let root: string;

function writeManifest(overrides: Record<string, unknown> = {}, sessionRoot = root): string {
  const manifest = {
    schemaVersion: 1,
    sessionID: 'alpha',
    sessionRoot: pathToFileURL(sessionRoot).href,
    backendURL: 'http://127.0.0.1:43210',
    fixtureManifestURL: pathToFileURL(path.join(sessionRoot, 'fixtures', 'manifest.json')).href,
    probeURL: pathToFileURL(path.join(sessionRoot, 'probe.json')).href,
    credentialNamespace: 'com.stratten.basil.validation.alpha.',
    createdAt: '2026-12-17T10:00:00Z',
    mode: 'developerLocal',
    ...overrides,
  };
  const manifestPath = path.join(sessionRoot, 'session.json');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  return manifestPath;
}

function rejection(argv: string[]): string {
  const result = bootstrapRuntimeProfile(argv, base);
  if (result.ok) throw new Error('expected a rejected launch');
  return result.message;
}

function profile(argv: string[]): RuntimeProfile {
  const result = bootstrapRuntimeProfile(argv, base);
  if (!result.ok) throw new Error(result.message);
  return result.profile;
}

beforeEach(() => {
  base = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'basil-validation-'))), 'sessions');
  root = path.join(base, 'alpha');
  mkdirSync(root, { recursive: true });
});

describe('bootstrapRuntimeProfile arguments', () => {
  it('is a normal launch without the flag', () => {
    const result = bootstrapRuntimeProfile(['electron', '.'], base);
    expect(result.ok && result.profile.isValidation).toBe(false);
  });

  it('rejects a repeated flag, a missing value, and a relative path', () => {
    const manifest = writeManifest();
    expect(rejection(['--validation-session', manifest, '--validation-session', manifest])).toBe('Validation launch rejected: --validation-session may be supplied only once.');
    expect(rejection(['--validation-session'])).toBe('Validation launch rejected: missing --validation-session value.');
    expect(rejection(['--validation-session', 'session.json'])).toBe('Validation launch rejected: manifest path must be absolute.');
  });

  it('rejects an unreadable or malformed manifest', () => {
    expect(rejection(['--validation-session', path.join(root, 'missing.json')])).toMatch(/^Validation launch rejected: could not load manifest/);
    writeFileSync(path.join(root, 'bad.json'), '{');
    expect(rejection(['--validation-session', path.join(root, 'bad.json')])).toMatch(/^Validation launch rejected: could not load manifest/);
    expect(rejection(['--validation-session', writeManifest({ mode: 'production' })])).toMatch(/^Validation launch rejected: could not load manifest/);
  });
});

describe('manifest validation', () => {
  it('accepts a well-formed session and exposes its paths', () => {
    const p = profile(['--validation-session', writeManifest()]);
    expect(p.isValidation).toBe(true);
    expect(p.sessionRoot).toBe(root);
    expect(p.manifest?.probePath).toBe(path.join(root, 'probe.json'));
  });

  it('rejects each broken rule with the Swift message', () => {
    const reject = (overrides: Record<string, unknown>) => rejection(['--validation-session', writeManifest(overrides)]);
    expect(reject({ schemaVersion: 2 })).toBe('Validation launch rejected: Unsupported validation manifest schema version 2.');
    expect(reject({ sessionID: '  ' })).toBe('Validation launch rejected: Validation manifest field sessionID must not be empty.');
    expect(reject({ probeURL: 'https://example.com/probe.json' })).toBe('Validation launch rejected: Validation manifest paths must be file URLs.');
    expect(reject({ probeURL: pathToFileURL(path.join(base, 'probe.json')).href })).toBe('Validation launch rejected: Validation manifest contains a path outside its session root.');
    expect(reject({ fixtureManifestURL: pathToFileURL(path.join(root, '..', 'escape.json')).href })).toBe('Validation launch rejected: Validation manifest contains a path outside its session root.');
    for (const backendURL of ['https://127.0.0.1:43210', 'http://example.com:43210', 'http://127.0.0.1', 'http://user:pw@127.0.0.1:43210', 'http://127.0.0.1:43210/api']) {
      expect(reject({ backendURL })).toBe('Validation launch rejected: Validation backend URL must be an http loopback URL with a port.');
    }
    expect(reject({ credentialNamespace: 'com.stratten.basil.validation.beta.' })).toBe('Validation launch rejected: Validation credential namespace does not belong to this session.');
  });

  it('accepts localhost with a trailing slash', () => {
    expect(profile(['--validation-session', writeManifest({ backendURL: 'http://localhost:43210/' })]).isValidation).toBe(true);
  });

  it('rejects the sessions folder itself and anything outside it', () => {
    mkdirSync(base, { recursive: true });
    expect(rejection(['--validation-session', writeManifest({}, base)])).toBe('Validation launch rejected: Validation session root is outside the owned sessions directory.');
    const outside = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'basil-outside-')));
    expect(rejection(['--validation-session', writeManifest({}, outside)])).toBe('Validation launch rejected: Validation session root is outside the owned sessions directory.');
  });

  it('resolves a symlinked session root before checking it', () => {
    const outside = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'basil-outside-')));
    const link = path.join(base, 'linked');
    symlinkSync(outside, link);
    const manifest = writeManifest({}, outside);
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf-8')), sessionRoot: pathToFileURL(link).href }));
    expect(rejection(['--validation-session', manifest])).toBe('Validation launch rejected: Validation session root is outside the owned sessions directory.');
  });
});

describe('RuntimeProfile', () => {
  it('suppresses ambient behavior and the permission gate for a fixture session', () => {
    const p = profile(['--validation-session', writeManifest()]);
    expect(p.suppressesAmbientBehavior).toBe(true);
    expect(p.skipsFirstRunPermissionGate).toBe(true);
    expect(p.credentialKey('com.basil.account')).toBe('com.stratten.basil.validation.alpha.com.basil.account');
  });

  it('turns ambient behavior back on for a fresh install unless it coexists', () => {
    const fresh = profile(['--validation-session', writeManifest({ freshInstall: true })]);
    expect(fresh.suppressesAmbientBehavior).toBe(false);
    expect(fresh.skipsFirstRunPermissionGate).toBe(false);
    const coexisting = profile(['--validation-session', writeManifest({ freshInstall: true, suppressAmbientBehavior: true })]);
    expect(coexisting.suppressesAmbientBehavior).toBe(true);
    expect(coexisting.skipsFirstRunPermissionGate).toBe(false);
  });

  it('leaves a normal launch untouched', () => {
    expect(RuntimeProfile.normal.suppressesAmbientBehavior).toBe(false);
    expect(RuntimeProfile.normal.credentialKey('com.basil.account')).toBe('com.basil.account');
    expect(RuntimeProfile.normal.sessionEnvironment()).toBeNull();
  });

  it('derives the session folders and backend from the manifest', () => {
    expect(profile(['--validation-session', writeManifest()]).sessionEnvironment()).toEqual({
      HOME: path.join(root, 'home'),
      BASIL_HOME: path.join(root, 'home', '.basil'),
      BASIL_APP_DATA_DIR: path.join(root, 'electron-user-data'),
      BASIL_APP_SUPPORT_DIR: path.join(root, 'electron-user-data'),
      BASIL_PORT: '43210',
      BASIL_SKIP_BACKEND_SPAWN: '1',
    });
  });
});
