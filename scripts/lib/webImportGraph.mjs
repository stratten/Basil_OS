// Works out which source files outside a web bundle's own folder the bundle pulls in, so the dev watcher can rebuild only the bundles a shared file change affects.
//
// It reads import statements, which is structured parsing of source syntax: static and dynamic imports, re-exports, CSS @import, and the script and stylesheet references in an entry page. Bare package names are ignored, and the aliases '@/' (the bundle's own src) and '@shared/' (web-components/shared) are resolved the way the bundles' vite configs resolve them.
// A file it cannot resolve is skipped. The watcher treats a changed file that no bundle reaches as unknown and rebuilds nothing for it, so a resolver gap shows up as a logged "no bundle imports this file" line and not as a silent stale bundle.

import fs from 'node:fs';
import path from 'node:path';

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.mts', '.css', '.json'];
const SCANNED_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.mts', '.css', '.html']);
const SPECIFIER_PATTERNS = [
  /\b(?:import|export)\s[^'"`;]*?\sfrom\s*['"]([^'"\n]+)['"]/g,
  /\bimport\s*['"]([^'"\n]+)['"]/g,
  /\bimport\(\s*['"]([^'"\n]+)['"]\s*\)/g,
  /@import\s+(?:url\(\s*)?['"]([^'"\n]+)['"]/g,
  /\b(?:src|href)=["']([^"'\n]+)["']/g,
];

/** The import specifiers a source file names, in file order, without duplicates. */
export function importSpecifiers(text) {
  const found = [];
  for (const pattern of SPECIFIER_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      if (!found.includes(match[1])) found.push(match[1]);
    }
  }
  return found;
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function resolveFile(base) {
  if (isFile(base)) return base;
  for (const extension of SOURCE_EXTENSIONS) {
    if (isFile(base + extension)) return base + extension;
  }
  for (const extension of SOURCE_EXTENSIONS) {
    const index = path.join(base, `index${extension}`);
    if (isFile(index)) return index;
  }
  return null;
}

/** The file a specifier names when imported from `fromFile`, or null for a bare package name or an unresolvable path. */
export function resolveSpecifier(specifier, fromFile, aliasRoots) {
  const clean = specifier.split(/[?#]/)[0];
  if (clean.startsWith('.')) return resolveFile(path.resolve(path.dirname(fromFile), clean));
  for (const [alias, root] of Object.entries(aliasRoots)) {
    if (clean === alias || clean.startsWith(`${alias}/`)) return resolveFile(path.join(root, clean.slice(alias.length)));
  }
  return null;
}

/**
 * Every file the bundle reaches by following imports from its entry pages. `aliasRoots` maps an alias prefix to a folder, for example { '@': <bundle>/src, '@shared': <web-components>/shared }.
 * Files under node_modules are never followed.
 */
export function importClosure(entryFiles, aliasRoots) {
  const reached = new Set();
  const pending = [...entryFiles];
  while (pending.length > 0) {
    const file = pending.pop();
    if (reached.has(file) || file.includes(`${path.sep}node_modules${path.sep}`)) continue;
    reached.add(file);
    if (!SCANNED_EXTENSIONS.has(path.extname(file))) continue;
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const specifier of importSpecifiers(text)) {
      const resolved = resolveSpecifier(specifier, file, aliasRoots);
      if (resolved && !reached.has(resolved)) pending.push(resolved);
    }
  }
  return reached;
}
