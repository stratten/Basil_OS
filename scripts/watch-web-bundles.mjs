#!/usr/bin/env node
// Rebuilds an embedded web bundle whenever its source changes, and stages the result where the running desktop host serves it from.
//
// Usage: node scripts/watch-web-bundles.mjs [--parent-pid PID] [--once <Component>]
//   --parent-pid PID   Exit when that process is gone, so the watcher never outlives the dev.sh that started it.
//   --once <Component> Rebuild and stage that bundle once, then exit (used to check the staging path).
//
// What it does:
//   - Watches web-components/ recursively. A change under a bundle's own folder rebuilds that bundle. A change to a file outside every bundle, such as web-components/shared, rebuilds only the bundles whose import graph reaches that file (see scripts/lib/webImportGraph.mjs).
//   - Builds with scripts/build-web-bundle.sh, which stages into shared-assets/<assetsDir>, then swaps that folder into desktop/resources/web-assets/<assetsDir>, the folder the host serves pages from. A failed build leaves the previous bundle in place.
//   - It never touches the backend or the host. The host reads the bundle from disk each time a window loads, so close and reopen a window to see its new build.
//   - Changes are debounced, builds run one at a time at low priority, and a change that arrives during a build is built afterward.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverBundles, WEB_COMPONENTS_DIR } from './web-bundles.mjs';
import { importClosure } from './lib/webImportGraph.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
// BASIL_WATCH_HOST_ASSETS_DIR points the swap at another folder, so the watcher can be exercised without touching the folder a running host serves.
const HOST_WEB_ASSETS_DIR = process.env.BASIL_WATCH_HOST_ASSETS_DIR || path.join(REPO_ROOT, 'desktop', 'resources', 'web-assets');
const SHARED_DIR = path.join(WEB_COMPONENTS_DIR, 'shared');
const DEBOUNCE_MS = 800;
const PARENT_POLL_MS = 5000;
const IGNORED_SEGMENTS = ['node_modules', 'dist', '.vite', '.turbo', 'coverage'];

function log(message) {
  const stamp = new Date().toLocaleTimeString('en-GB', { hour12: false });
  process.stdout.write(`[web-watch ${stamp}] ${message}\n`);
}

/** True for paths that are build output, dependencies, editor scratch files, or tests, none of which change a bundle. */
export function isIgnoredPath(relativePath) {
  const segments = relativePath.split(path.sep);
  if (segments.some((segment) => IGNORED_SEGMENTS.includes(segment))) return true;
  const base = segments[segments.length - 1];
  if (base === '.DS_Store' || base.endsWith('~') || base.endsWith('.swp') || base.endsWith('.tmp') || base.startsWith('.#')) return true;
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(base) || segments.includes('__tests__')) return true;
  return false;
}

/** Copies a staged bundle into the host's web-assets folder through a temporary sibling, so a page load never sees a half-copied folder. */
export function swapIntoHostAssets(stagedDir, assetsDir, hostRoot = HOST_WEB_ASSETS_DIR) {
  const destination = path.join(hostRoot, assetsDir);
  const incoming = `${destination}.incoming-${process.pid}`;
  const outgoing = `${destination}.outgoing-${process.pid}`;
  fs.rmSync(incoming, { recursive: true, force: true });
  fs.cpSync(stagedDir, incoming, { recursive: true });
  fs.rmSync(outgoing, { recursive: true, force: true });
  if (fs.existsSync(destination)) fs.renameSync(destination, outgoing);
  fs.renameSync(incoming, destination);
  fs.rmSync(outgoing, { recursive: true, force: true });
}

function runBuild(component) {
  return new Promise((resolve) => {
    const child = spawn('nice', ['-n', '10', 'bash', path.join(SCRIPT_DIR, 'build-web-bundle.sh'), component], { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    const tail = [];
    const keep = (chunk) => {
      for (const line of chunk.toString().split('\n')) {
        if (line.trim()) tail.push(line);
      }
      if (tail.length > 40) tail.splice(0, tail.length - 40);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (error) => resolve({ ok: false, output: [String(error)] }));
    child.on('close', (code) => resolve({ ok: code === 0, output: tail }));
  });
}

class BundleWatcher {
  constructor() {
    this.bundles = [];
    this.closures = new Map();
    this.pending = new Set();
    this.timer = null;
    this.building = false;
  }

  refreshBundles() {
    const { bundles, unregistered } = discoverBundles();
    this.bundles = bundles;
    for (const name of unregistered) log(`web-components/${name} has pages but no "basilWebBundle" registration in its package.json, so it is not watched.`);
  }

  closureOf(bundle) {
    const aliasRoots = { '@': path.join(bundle.componentDir, 'src'), '/src': path.join(bundle.componentDir, 'src'), '@shared': SHARED_DIR };
    const entryFiles = bundle.entries.map((entry) => path.join(bundle.componentDir, entry));
    const closure = importClosure(entryFiles, aliasRoots);
    this.closures.set(bundle.component, closure);
    return closure;
  }

  /** The bundles a changed absolute path affects. */
  affectedBundles(absolutePath) {
    for (const bundle of this.bundles) {
      if (absolutePath === bundle.componentDir || absolutePath.startsWith(bundle.componentDir + path.sep)) return [bundle];
    }
    const affected = this.bundles.filter((bundle) => (this.closures.get(bundle.component) ?? this.closureOf(bundle)).has(absolutePath));
    if (affected.length > 0) return affected;
    // A file that no bundle reached may be new, or newly imported. Rebuild the graphs once and look again.
    for (const bundle of this.bundles) this.closureOf(bundle);
    return this.bundles.filter((bundle) => this.closures.get(bundle.component).has(absolutePath));
  }

  onFileEvent(relativePath) {
    if (!relativePath || isIgnoredPath(relativePath)) return;
    const absolutePath = path.join(WEB_COMPONENTS_DIR, relativePath);
    const affected = this.affectedBundles(absolutePath);
    if (affected.length === 0) {
      log(`${relativePath} changed, but no bundle imports it.`);
      return;
    }
    for (const bundle of affected) this.pending.add(bundle.component);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.drain(), DEBOUNCE_MS);
  }

  async drain() {
    if (this.building) return;
    this.building = true;
    try {
      while (this.pending.size > 0) {
        const component = this.pending.values().next().value;
        this.pending.delete(component);
        await this.buildOne(component);
      }
    } finally {
      this.building = false;
    }
  }

  async buildOne(component) {
    const bundle = this.bundles.find((candidate) => candidate.component === component);
    if (!bundle) return;
    const started = Date.now();
    log(`Rebuilding ${component}...`);
    const result = await runBuild(component);
    if (!result.ok) {
      log(`${component} build FAILED, so the previous bundle is still in use. Last output:`);
      for (const line of result.output.slice(-25)) process.stdout.write(`    ${line}\n`);
      return;
    }
    try {
      swapIntoHostAssets(bundle.stagedDir, bundle.assetsDir);
    } catch (error) {
      log(`${component} built, but copying it into the host failed: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    this.closureOf(bundle);
    log(`${component} rebuilt in ${((Date.now() - started) / 1000).toFixed(1)}s and staged for the host. Close and reopen its window to load it.`);
  }

  start() {
    this.refreshBundles();
    for (const bundle of this.bundles) this.closureOf(bundle);
    fs.watch(WEB_COMPONENTS_DIR, { recursive: true }, (_event, filename) => this.onFileEvent(filename ?? ''));
    log(`Watching ${this.bundles.length} web bundles under web-components/. Changes rebuild only the bundle they affect; the backend and the host are not touched.`);
  }
}

function watchParent(parentPid) {
  setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch {
      log('The process that started the watcher has exited, so the watcher is stopping.');
      process.exit(0);
    }
  }, PARENT_POLL_MS).unref();
}

async function main(argv) {
  const parentIndex = argv.indexOf('--parent-pid');
  if (parentIndex >= 0) {
    const parentPid = Number(argv[parentIndex + 1]);
    if (!Number.isInteger(parentPid) || parentPid <= 1) throw new Error('--parent-pid needs a process id.');
    watchParent(parentPid);
  }
  const onceIndex = argv.indexOf('--once');
  const watcher = new BundleWatcher();
  if (onceIndex >= 0) {
    watcher.refreshBundles();
    const component = argv[onceIndex + 1];
    await watcher.buildOne(component);
    return;
  }
  watcher.start();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`web-watch: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
