import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shell } from 'electron';

/** Port of `BridgeOpenPolicy`: decides how page- and backend-originated open requests are honored, so web content can never launch code directly. */

/** Opening one of these runs code, so it is shown in Finder instead. */
export const REVEAL_ONLY_EXTENSIONS: ReadonlySet<string> = new Set([
  'action', 'app', 'applescript', 'bash', 'bat', 'bundle', 'cjs', 'cmd', 'command', 'csh', 'dmg',
  'dylib', 'exe', 'fileloc', 'img', 'inetloc', 'iso', 'jar', 'js', 'kext', 'ksh', 'mjs', 'mpkg',
  'msi', 'osax', 'php', 'pkg', 'pl', 'plugin', 'prefpane', 'ps1', 'py', 'rb', 'scpt', 'scptd',
  'service', 'sh', 'shortcut', 'so', 'terminal', 'tool', 'url', 'vbs', 'webloc', 'workflow', 'zsh',
]);

/** Directory extensions macOS treats as packages, which Finder opens by launching or installing them. */
const PACKAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  'app', 'appex', 'bundle', 'framework', 'kext', 'mpkg', 'pkg', 'plugin', 'prefpane', 'qlgenerator', 'saver', 'xpc',
]);

export type LocalFileAction = 'open' | 'revealInFinder' | 'missing';
export type ExternalUrlAction = 'open' | 'localFile' | 'refuse';

type StatFs = Pick<typeof fs, 'statSync' | 'existsSync'>;

/** `NSWorkspace.isFilePackage`: a package-type extension, or a bundle's `Contents` directory. */
function isFilePackage(dirPath: string, extension: string, fileSystem: StatFs): boolean {
  return PACKAGE_EXTENSIONS.has(extension) || (extension !== '' && fileSystem.existsSync(path.join(dirPath, 'Contents')));
}

export function localFileAction(filePath: string, fileSystem: StatFs = fs): LocalFileAction {
  const resolved = path.resolve(filePath);
  let stat: fs.Stats;
  try {
    stat = fileSystem.statSync(resolved);
  } catch {
    return 'missing';
  }
  const extension = path.extname(resolved).slice(1).toLowerCase();
  if (REVEAL_ONLY_EXTENSIONS.has(extension)) return 'revealInFinder';
  if (stat.isDirectory()) return isFilePackage(resolved, extension, fileSystem) ? 'revealInFinder' : 'open';
  if ((stat.mode & 0o111) !== 0) return 'revealInFinder';
  return 'open';
}

export function externalUrlAction(rawUrl: string): ExternalUrlAction {
  let protocol: string;
  try {
    protocol = new URL(rawUrl).protocol;
  } catch {
    return 'refuse';
  }
  if (protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:') return 'open';
  if (protocol === 'file:') return 'localFile';
  return 'refuse';
}

/** Opens a local file with its default app, reveals anything that would run code, and returns false for a missing file. */
export async function openLocalFile(filePath: string): Promise<boolean> {
  const resolved = path.resolve(filePath);
  switch (localFileAction(resolved)) {
    case 'open':
      return (await shell.openPath(resolved)) === '';
    case 'revealInFinder':
      shell.showItemInFolder(resolved);
      return true;
    case 'missing':
      return false;
  }
}

/** Opens a web or mail link in the default app, a `file:` URL as a local file, and refuses every other scheme. */
export async function openExternalUrl(rawUrl: string): Promise<boolean> {
  switch (externalUrlAction(rawUrl)) {
    case 'open':
      await shell.openExternal(rawUrl);
      return true;
    case 'localFile':
      return openLocalFile(fileURLToPath(rawUrl));
    case 'refuse':
      return false;
  }
}
