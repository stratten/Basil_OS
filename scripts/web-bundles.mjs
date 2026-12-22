#!/usr/bin/env node
// Discovers the embedded web bundles from web-components/ instead of keeping a hand-written list.
//
// A package under web-components/ is a bundle when its package.json has a "basilWebBundle" object:
//   "basilWebBundle": { "assetsDir": "TranscriptionWidgetWebAssets" }
//   "basilWebBundle": { "assetsDir": "SetupAssistantWebAssets", "dedicatedBuilder": "scripts/build-setup-assistant-assets.sh" }
// assetsDir is the folder under shared-assets/ the built bundle is staged into. dedicatedBuilder, when present, names a canonical script that owns the release build of that bundle (it does extra work around the Vite build); the generic builder skips it, while the dev watcher still rebuilds it with a plain Vite build.
// The entry pages are read from the package's vite config: every 'src/entries/<name>.html' it names is an entry the build must produce.
//
// Usage: node scripts/web-bundles.mjs list [--generic]
//   Prints one tab-separated line per bundle: <Component> <assetsDir> <entry1,entry2,...>. --generic leaves out bundles that have a dedicatedBuilder.
//   Prints a warning on stderr for every package that has a vite config and src/entries pages but is not registered, and exits 1 if any exists.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WEB_COMPONENTS_DIR = path.join(REPO_ROOT, 'web-components');
export const SHARED_ASSETS_DIR = path.join(REPO_ROOT, 'shared-assets');
const VITE_CONFIG_NAMES = ['vite.config.mts', 'vite.config.ts', 'vite.config.mjs', 'vite.config.js'];
const ENTRY_PATTERN = /['"](src\/entries\/[^'"\n]+\.html)['"]/g;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function findViteConfig(componentDir) {
  for (const name of VITE_CONFIG_NAMES) {
    const candidate = path.join(componentDir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** Every 'src/entries/x.html' string the vite config names, in order, without duplicates. */
export function entriesFromViteConfig(configText) {
  const entries = [];
  for (const match of configText.matchAll(ENTRY_PATTERN)) {
    if (!entries.includes(match[1])) entries.push(match[1]);
  }
  return entries;
}

/** Throws when a registered bundle is malformed, so a bad registration fails loudly instead of silently dropping a bundle. */
export function discoverBundles(webComponentsDir = WEB_COMPONENTS_DIR) {
  const bundles = [];
  const unregistered = [];
  for (const dirent of fs.readdirSync(webComponentsDir, { withFileTypes: true })) {
    if (!dirent.isDirectory() || dirent.name === 'node_modules' || dirent.name === 'shared') continue;
    const componentDir = path.join(webComponentsDir, dirent.name);
    const packageFile = path.join(componentDir, 'package.json');
    if (!fs.existsSync(packageFile)) continue;
    const viteConfig = findViteConfig(componentDir);
    const registration = readJson(packageFile).basilWebBundle;
    if (!registration) {
      if (viteConfig && entriesFromViteConfig(fs.readFileSync(viteConfig, 'utf8')).length > 0) unregistered.push(dirent.name);
      continue;
    }
    if (typeof registration.assetsDir !== 'string' || !/^[A-Za-z0-9]+(Web)?Assets$/.test(registration.assetsDir)) {
      throw new Error(`${dirent.name}/package.json: basilWebBundle.assetsDir must be a folder name ending in Assets.`);
    }
    if (!viteConfig) throw new Error(`${dirent.name}: registered as a web bundle but has no vite config.`);
    const entries = entriesFromViteConfig(fs.readFileSync(viteConfig, 'utf8'));
    if (entries.length === 0) throw new Error(`${dirent.name}: ${path.basename(viteConfig)} names no src/entries/*.html page.`);
    for (const entry of entries) {
      if (!fs.existsSync(path.join(componentDir, entry))) throw new Error(`${dirent.name}: ${entry} is named in the vite config but missing from the source.`);
    }
    bundles.push({
      component: dirent.name,
      componentDir,
      assetsDir: registration.assetsDir,
      stagedDir: path.join(SHARED_ASSETS_DIR, registration.assetsDir),
      entries,
      dedicatedBuilder: typeof registration.dedicatedBuilder === 'string' ? registration.dedicatedBuilder : null,
    });
  }
  const seen = new Map();
  for (const bundle of bundles) {
    const owner = seen.get(bundle.assetsDir);
    if (owner) throw new Error(`${bundle.component} and ${owner} both stage into ${bundle.assetsDir}.`);
    seen.set(bundle.assetsDir, bundle.component);
  }
  bundles.sort((a, b) => a.component.localeCompare(b.component));
  return { bundles, unregistered: unregistered.sort() };
}

function main(argv) {
  const [command, ...flags] = argv;
  if (command !== 'list') {
    process.stderr.write('Usage: node scripts/web-bundles.mjs list [--generic]\n');
    return 2;
  }
  const genericOnly = flags.includes('--generic');
  const { bundles, unregistered } = discoverBundles();
  for (const bundle of bundles) {
    if (genericOnly && bundle.dedicatedBuilder) continue;
    process.stdout.write(`${bundle.component}\t${bundle.assetsDir}\t${bundle.entries.join(',')}\n`);
  }
  for (const name of unregistered) {
    process.stderr.write(`web-bundles: web-components/${name} has a vite config and src/entries pages but no "basilWebBundle" in its package.json, so no builder or watcher will build it.\n`);
  }
  return unregistered.length > 0 ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`web-bundles: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
