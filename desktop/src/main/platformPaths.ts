import os from 'node:os';
import path from 'node:path';

/**
 * Cross-platform storage root resolver matching backend/src/api/core/runtime/platform_paths.py
 * and backend/src/api/main.py.
 */

export function resolveBasilHome(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = env.BASIL_HOME?.trim();
  if (override) {
    return path.resolve(override);
  }
  if (platform === 'linux' && env.BASIL_USE_XDG === '1') {
    const xdgData = env.XDG_DATA_HOME?.trim() || path.join(os.homedir(), '.local', 'share');
    return path.join(xdgData, 'basil');
  }
  return path.join(os.homedir(), '.basil');
}

export function resolveRuntimeDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = env.BASIL_RUNTIME_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(resolveBasilHome(platform, env), 'runtime');
}

export function resolveAppSupportDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = env.BASIL_APP_SUPPORT_DIR?.trim() || env.BASIL_APP_DATA_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  if (platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Basil');
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'Basil');
  }
  const xdgState = env.XDG_STATE_HOME?.trim() || path.join(os.homedir(), '.local', 'state');
  return path.join(xdgState, 'basil');
}

export function resolveBackendCredentialsPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return path.join(resolveRuntimeDir(platform, env), 'backend_credentials.json');
}

export function resolveServerPortPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return path.join(resolveAppSupportDir(platform, env), 'server_port');
}

export function resolveStartupProgressPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return path.join(resolveRuntimeDir(platform, env), 'startup_progress.txt');
}
