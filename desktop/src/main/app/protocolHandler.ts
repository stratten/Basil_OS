import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export type ResolvedAssetResult =
  | { ok: true; filePath: string }
  | { ok: false; status: 400 | 403 | 404; reason: string };

/**
 * Pure, testable canonical path resolver for the privileged `basil-app://app/...` scheme.
 * Rejects malformed URLs, non-`app` hosts, null bytes, path traversal (`..` / `%2e%2e`),
 * and symlinks escaping `webAssetsRoot`.
 */
export function resolveBasilAppAssetPath(
  requestUrl: string,
  webAssetsRoot: string,
): ResolvedAssetResult {
  const canonicalRoot = fs.realpathSync(path.resolve(webAssetsRoot));
  const rootPrefix = canonicalRoot.endsWith(path.sep) ? canonicalRoot : canonicalRoot + path.sep;

  let parsed: URL;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return { ok: false, status: 400, reason: 'Bad Request' };
  }

  if (parsed.protocol !== 'basil-app:') {
    return { ok: false, status: 403, reason: 'Forbidden scheme' };
  }
  if (parsed.hostname !== 'app') {
    return { ok: false, status: 403, reason: 'Forbidden host' };
  }

  // Inspect the raw unnormalized path portion BEFORE WHATWG URL dot-segment collapsing so
  // traversal attempts like `basil-app://app/../../etc/passwd` return 403 instead of 404.
  const rawAfterAuthority = requestUrl.replace(/^basil-app:\/\/[^/?#]*/i, '').split(/[?#]/)[0] ?? '';
  let rawDecoded: string;
  try {
    rawDecoded = decodeURIComponent(rawAfterAuthority);
  } catch {
    return { ok: false, status: 400, reason: 'Malformed path' };
  }
  if (rawDecoded.includes('\0') || rawDecoded.includes('\\')) {
    return { ok: false, status: 403, reason: 'Forbidden path character' };
  }
  if (rawDecoded.split('/').some((segment) => segment === '..')) {
    return { ok: false, status: 403, reason: 'Path traversal forbidden' };
  }

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(parsed.pathname);
  } catch {
    return { ok: false, status: 400, reason: 'Malformed path' };
  }

  if (decodedPathname.includes('\0') || decodedPathname.includes('\\')) {
    return { ok: false, status: 403, reason: 'Forbidden path character' };
  }

  const normalizedSegments = decodedPathname.split('/').filter(Boolean);
  if (normalizedSegments.some((segment) => segment === '..')) {
    return { ok: false, status: 403, reason: 'Path traversal forbidden' };
  }

  const relativePath = normalizedSegments.join(path.sep);
  const candidatePath = path.resolve(canonicalRoot, relativePath);
  if (candidatePath !== canonicalRoot && !candidatePath.startsWith(rootPrefix)) {
    return { ok: false, status: 403, reason: 'Path escapes root' };
  }

  let realCandidate: string;
  try {
    realCandidate = fs.realpathSync(candidatePath);
  } catch {
    return { ok: false, status: 404, reason: 'Not Found' };
  }

  if (realCandidate !== canonicalRoot && !realCandidate.startsWith(rootPrefix)) {
    return { ok: false, status: 403, reason: 'Symlink escapes root' };
  }

  const stat = fs.statSync(realCandidate);
  if (!stat.isFile()) {
    return { ok: false, status: 403, reason: 'Directory listing forbidden' };
  }

  return { ok: true, filePath: realCandidate };
}

export function registerBasilAppSchemePrivilege(electronProtocol: Electron.Protocol): void {
  electronProtocol.registerSchemesAsPrivileged([
    {
      scheme: 'basil-app',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
    {
      scheme: 'basil-preview-file',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
}

export function installBasilAppProtocolHandler(
  electronProtocol: Electron.Protocol,
  electronNet: Electron.Net,
  webAssetsRoot: string,
): void {
  electronProtocol.handle('basil-app', (request) => {
    const resolved = resolveBasilAppAssetPath(request.url, webAssetsRoot);
    if (!resolved.ok) {
      return new Response(resolved.reason, { status: resolved.status });
    }
    return electronNet.fetch(pathToFileURL(resolved.filePath).toString());
  });
}
