import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Port of `ValidationSessionManifest`, with its URLs already turned into paths. */
export interface ValidationSessionManifest {
  schemaVersion: number;
  sessionID: string;
  sessionRoot: string;
  backendURL: URL;
  fixtureManifestPath: string;
  probePath: string;
  credentialNamespace: string;
  createdAt: string;
  mode: 'developerLocal';
  freshInstall?: boolean;
  suppressAmbientBehavior?: boolean;
}

export type RuntimeProfileBootstrapResult = { ok: true; profile: RuntimeProfile } | { ok: false; message: string };

const SUPPORTED_SCHEMA_VERSION = 1;

/** Port of `BasilRuntimeProfile`: a normal launch, or a validation session that must not touch the owner's real account. */
export class RuntimeProfile {
  static readonly normal = new RuntimeProfile(null);

  constructor(readonly manifest: ValidationSessionManifest | null) {}

  get isValidation(): boolean {
    return this.manifest !== null;
  }

  get isFreshInstall(): boolean {
    return this.manifest?.freshInstall === true;
  }

  /** A fixture session keeps off whatever could collide with a normal Basil on this Mac: global hotkeys, key monitors, the setup resume toast, the mini panels, and meeting and activity startup. A fresh-install session turns them back on unless it was launched to coexist with a normal Basil. */
  get suppressesAmbientBehavior(): boolean {
    return this.isValidation && (!this.isFreshInstall || this.manifest?.suppressAmbientBehavior === true);
  }

  /** Only a fixture session skips the first-run permission gate; a fresh-install session always shows it. */
  get skipsFirstRunPermissionGate(): boolean {
    return this.isValidation && !this.isFreshInstall;
  }

  get sessionRoot(): string | null {
    return this.manifest?.sessionRoot ?? null;
  }

  credentialKey(normalKey: string): string {
    return this.manifest ? `${this.manifest.credentialNamespace}${normalKey}` : normalKey;
  }

  /** The folders a validation session owns, derived from the manifest so isolation never depends on the launching script's environment. */
  sessionEnvironment(): Record<string, string> | null {
    if (!this.manifest) return null;
    const home = path.join(this.manifest.sessionRoot, 'home');
    const appData = path.join(this.manifest.sessionRoot, 'electron-user-data');
    return {
      HOME: home,
      BASIL_HOME: path.join(home, '.basil'),
      BASIL_APP_DATA_DIR: appData,
      BASIL_APP_SUPPORT_DIR: appData,
      BASIL_PORT: this.manifest.backendURL.port,
      BASIL_SKIP_BACKEND_SPAWN: '1',
    };
  }
}

/** `~/Library/Application Support/BasilValidation/sessions` of the signed-in account, which a validation launch's `HOME` does not move. */
export function defaultValidationSessionBase(): string {
  return path.join(os.userInfo().homedir, 'Library', 'Application Support', 'BasilValidation', 'sessions');
}

/** `BasilRuntimeProfile.bootstrap(arguments:sessionBaseURL:)`. */
export function bootstrapRuntimeProfile(argv: readonly string[], sessionBase: string = defaultValidationSessionBase()): RuntimeProfileBootstrapResult {
  const indices = argv.flatMap((arg, index) => (arg === '--validation-session' ? [index] : []));
  if (indices.length === 0) return { ok: true, profile: RuntimeProfile.normal };
  if (indices.length > 1) return { ok: false, message: 'Validation launch rejected: --validation-session may be supplied only once.' };
  const manifestPath = argv[indices[0] + 1];
  if (manifestPath === undefined) return { ok: false, message: 'Validation launch rejected: missing --validation-session value.' };
  if (!manifestPath.startsWith('/')) return { ok: false, message: 'Validation launch rejected: manifest path must be absolute.' };
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.normalize(manifestPath), 'utf-8'));
  } catch (error) {
    return { ok: false, message: `Validation launch rejected: could not load manifest (${error instanceof Error ? error.message : String(error)}).` };
  }
  const decoded = decodeManifest(raw);
  if (typeof decoded === 'string') return { ok: false, message: `Validation launch rejected: could not load manifest (${decoded}).` };
  const problem = validateManifest(decoded, sessionBase);
  if (problem) return { ok: false, message: `Validation launch rejected: ${problem}` };
  return { ok: true, profile: new RuntimeProfile(decoded.manifest) };
}

interface DecodedManifest {
  manifest: ValidationSessionManifest;
  pathsAreFileURLs: boolean;
}

function decodeManifest(raw: unknown): DecodedManifest | string {
  if (!raw || typeof raw !== 'object') return 'the manifest is not a JSON object';
  const value = raw as Record<string, unknown>;
  const text = (key: string): string | null => (typeof value[key] === 'string' ? (value[key] as string) : null);
  const url = (key: string): URL | null => {
    const s = text(key);
    if (s === null) return null;
    try {
      return new URL(s);
    } catch {
      return null;
    }
  };
  if (typeof value.schemaVersion !== 'number' || !Number.isInteger(value.schemaVersion)) return 'schemaVersion is missing';
  for (const key of ['sessionID', 'credentialNamespace', 'createdAt']) if (text(key) === null) return `${key} is missing`;
  const sessionRoot = url('sessionRoot');
  const backendURL = url('backendURL');
  const fixtureManifest = url('fixtureManifestURL');
  const probe = url('probeURL');
  if (!sessionRoot || !backendURL || !fixtureManifest || !probe) return 'a URL field is missing or malformed';
  if (value.mode !== 'developerLocal') return 'mode is not developerLocal';
  for (const key of ['freshInstall', 'suppressAmbientBehavior']) if (value[key] !== undefined && value[key] !== null && typeof value[key] !== 'boolean') return `${key} is not a boolean`;
  const fileURLs = [sessionRoot, fixtureManifest, probe].every((u) => u.protocol === 'file:');
  const toPath = (u: URL): string => (u.protocol === 'file:' ? fileURLToPath(u) : u.pathname);
  return {
    manifest: {
      schemaVersion: value.schemaVersion,
      sessionID: text('sessionID')!,
      sessionRoot: toPath(sessionRoot),
      backendURL,
      fixtureManifestPath: toPath(fixtureManifest),
      probePath: toPath(probe),
      credentialNamespace: text('credentialNamespace')!,
      createdAt: text('createdAt')!,
      mode: 'developerLocal',
      freshInstall: typeof value.freshInstall === 'boolean' ? value.freshInstall : undefined,
      suppressAmbientBehavior: typeof value.suppressAmbientBehavior === 'boolean' ? value.suppressAmbientBehavior : undefined,
    },
    pathsAreFileURLs: fileURLs,
  };
}

/** `ValidationSessionManifest.validated(sessionBaseURL:)`, rule for rule and message for message. */
function validateManifest({ manifest, pathsAreFileURLs }: DecodedManifest, sessionBase: string): string | null {
  if (manifest.schemaVersion !== SUPPORTED_SCHEMA_VERSION) return `Unsupported validation manifest schema version ${manifest.schemaVersion}.`;
  if (!manifest.sessionID.trim()) return 'Validation manifest field sessionID must not be empty.';
  if (!pathsAreFileURLs) return 'Validation manifest paths must be file URLs.';
  const base = resolveSymlinksInPath(sessionBase);
  const root = resolveSymlinksInPath(manifest.sessionRoot);
  if (!isStrictDescendant(root, base)) return 'Validation session root is outside the owned sessions directory.';
  if (!isStrictDescendant(resolveSymlinksInPath(manifest.fixtureManifestPath), root) || !isStrictDescendant(resolveSymlinksInPath(manifest.probePath), root)) {
    return 'Validation manifest contains a path outside its session root.';
  }
  const backend = manifest.backendURL;
  const host = backend.hostname.toLowerCase();
  if (backend.protocol !== 'http:' || (host !== 'localhost' && host !== '127.0.0.1') || !backend.port || backend.username || backend.password || (backend.pathname !== '' && backend.pathname !== '/')) {
    return 'Validation backend URL must be an http loopback URL with a port.';
  }
  if (!manifest.credentialNamespace.startsWith(`com.stratten.basil.validation.${manifest.sessionID}.`)) return 'Validation credential namespace does not belong to this session.';
  return null;
}

/** `URL.resolvingSymlinksInPath().standardizedFileURL`: the deepest existing ancestor is resolved, and the rest of the path is kept as written. */
export function resolveSymlinksInPath(target: string): string {
  const normalized = path.resolve(target);
  const pending: string[] = [];
  let current = normalized;
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...pending.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return normalized;
      pending.push(path.basename(current));
      current = parent;
    }
  }
}

function isStrictDescendant(candidate: string, ancestor: string): boolean {
  const relative = path.relative(ancestor, candidate);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}
