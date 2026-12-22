// Run with: node --test scripts/web-bundles.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { discoverBundles, entriesFromViteConfig } from './web-bundles.mjs';
import { importClosure, importSpecifiers, resolveSpecifier } from './lib/webImportGraph.mjs';
import { isIgnoredPath, swapIntoHostAssets } from './watch-web-bundles.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'basil-web-bundles-'));
}

test('every package with pages under web-components is registered as a bundle', () => {
  const { bundles, unregistered } = discoverBundles();
  assert.deepEqual(unregistered, [], 'Register these with a "basilWebBundle" entry in package.json.');
  assert.ok(bundles.length >= 18);
});

test('discovered bundles stage into unique folders and every entry page exists', () => {
  const { bundles } = discoverBundles();
  assert.equal(new Set(bundles.map((bundle) => bundle.assetsDir)).size, bundles.length);
  for (const bundle of bundles) {
    assert.ok(bundle.entries.length > 0, bundle.component);
    for (const entry of bundle.entries) assert.ok(fs.existsSync(path.join(bundle.componentDir, entry)), `${bundle.component} ${entry}`);
  }
});

test('the desktop host serves the folders the bundles stage into', () => {
  const manifest = fs.readFileSync(path.join(REPO_ROOT, 'desktop', 'src', 'shared', 'windowManifest.ts'), 'utf8');
  const { bundles } = discoverBundles();
  for (const bundleDir of [...manifest.matchAll(/bundleDir:\s*'([^']+)'/g)].map((match) => match[1])) {
    assert.ok(bundles.some((bundle) => bundle.assetsDir === bundleDir), `No discovered bundle stages into ${bundleDir}, which windowManifest.ts loads.`);
  }
});

test('dedicated builders named in a registration exist', () => {
  const { bundles } = discoverBundles();
  const dedicated = bundles.filter((bundle) => bundle.dedicatedBuilder);
  assert.deepEqual(dedicated.map((bundle) => bundle.component).sort(), ['ProfileMemorySkillsEditor', 'SettingsWebComponents', 'SetupAssistantWebComponents', 'SkillReconciliationWorkspace']);
  for (const bundle of dedicated) assert.ok(fs.existsSync(path.join(REPO_ROOT, bundle.dedicatedBuilder)), bundle.dedicatedBuilder);
});

test('entry pages are read from the vite config without duplicates', () => {
  const config = `input: { a: 'src/entries/a.html', "b": "src/entries/b.html", again: 'src/entries/a.html' }`;
  assert.deepEqual(entriesFromViteConfig(config), ['src/entries/a.html', 'src/entries/b.html']);
  assert.deepEqual(entriesFromViteConfig('export default {}'), []);
});

test('import specifiers cover static, dynamic, re-export, css and page references', () => {
  const text = [
    `import a from './a'`,
    `import { b } from "../b"`,
    `export * from './c'`,
    `import './d.css'`,
    `const e = import('./e')`,
    `@import '../f.css';`,
    `<script type="module" src="./main.tsx"></script>`,
  ].join('\n');
  assert.deepEqual(importSpecifiers(text).sort(), ['../b', '../f.css', './a', './c', './d.css', './e', './main.tsx'].sort());
});

test('the import closure follows relative and aliased imports into shared code and ignores packages', () => {
  const root = tempDir();
  try {
    const shared = path.join(root, 'shared');
    const bundleSrc = path.join(root, 'Bundle', 'src');
    fs.mkdirSync(path.join(shared, 'ui'), { recursive: true });
    fs.mkdirSync(path.join(bundleSrc, 'entries'), { recursive: true });
    fs.writeFileSync(path.join(shared, 'ui', 'Button.tsx'), `import './button.css'\nimport { tone } from '../theme'\nimport React from 'react'`);
    fs.writeFileSync(path.join(shared, 'ui', 'button.css'), `.b{}`);
    fs.writeFileSync(path.join(shared, 'theme.ts'), `export const tone = 1`);
    fs.writeFileSync(path.join(shared, 'unused.ts'), `export const unused = 1`);
    fs.writeFileSync(path.join(bundleSrc, 'main.tsx'), `import { Button } from '@shared/ui/Button'\nimport App from '@/App'`);
    fs.writeFileSync(path.join(bundleSrc, 'App.tsx'), `export default function App() { return null }`);
    fs.writeFileSync(path.join(bundleSrc, 'entries', 'page.html'), `<script type="module" src="../main.tsx"></script>`);
    const aliasRoots = { '@': bundleSrc, '@shared': shared };
    const closure = importClosure([path.join(bundleSrc, 'entries', 'page.html')], aliasRoots);
    for (const expected of [path.join(shared, 'ui', 'Button.tsx'), path.join(shared, 'ui', 'button.css'), path.join(shared, 'theme.ts'), path.join(bundleSrc, 'App.tsx')]) {
      assert.ok(closure.has(expected), expected);
    }
    assert.ok(!closure.has(path.join(shared, 'unused.ts')));
    assert.equal(resolveSpecifier('react', path.join(bundleSrc, 'main.tsx'), aliasRoots), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the real bundles reach shared code, so a shared change can find the bundles it affects', () => {
  const { bundles } = discoverBundles();
  const transcription = bundles.find((bundle) => bundle.component === 'TranscriptionWidget');
  const closure = importClosure(
    transcription.entries.map((entry) => path.join(transcription.componentDir, entry)),
    { '@': path.join(transcription.componentDir, 'src'), '/src': path.join(transcription.componentDir, 'src'), '@shared': path.join(REPO_ROOT, 'web-components', 'shared') },
  );
  assert.ok(closure.has(path.join(REPO_ROOT, 'web-components', 'shared', 'bubble', 'AnimatedBubble.tsx')));
});

test('build output, dependencies, scratch files and tests do not trigger a rebuild', () => {
  for (const ignored of ['TranscriptionWidget/dist/assets/a.js', 'Board/node_modules/x/index.js', 'A/src/.DS_Store', 'A/src/a.tsx~', 'A/src/a.test.tsx', 'A/src/__tests__/a.ts']) {
    assert.equal(isIgnoredPath(ignored), true, ignored);
  }
  for (const kept of ['TranscriptionWidget/src/a.tsx', 'shared/theme/webTheme.ts', 'A/src/styles/a.css', 'A/vite.config.mts']) {
    assert.equal(isIgnoredPath(kept), false, kept);
  }
});

test('swapping a bundle into the host folder replaces it whole and leaves no temporary folders', () => {
  const root = tempDir();
  try {
    const staged = path.join(root, 'staged');
    const host = path.join(root, 'host');
    fs.mkdirSync(path.join(staged, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(staged, 'assets', 'new.js'), 'new');
    fs.mkdirSync(path.join(host, 'DemoAssets', 'assets'), { recursive: true });
    fs.writeFileSync(path.join(host, 'DemoAssets', 'assets', 'old.js'), 'old');
    swapIntoHostAssets(staged, 'DemoAssets', host);
    assert.deepEqual(fs.readdirSync(path.join(host, 'DemoAssets', 'assets')), ['new.js']);
    assert.deepEqual(fs.readdirSync(host), ['DemoAssets']);
    swapIntoHostAssets(staged, 'FirstTimeAssets', host);
    assert.deepEqual(fs.readdirSync(host).sort(), ['DemoAssets', 'FirstTimeAssets']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
