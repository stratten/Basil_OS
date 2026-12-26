// @vitest-environment node

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB_COMPONENTS_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'build', 'coverage', '.vite']);

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    if (SKIPPED_DIRECTORIES.has(name)) return [];
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(tsx|ts)$/.test(name) && !/\.test\.(tsx|ts)$/.test(name) ? [path] : [];
  });
}

/** Characters that stand in for a chevron when they are typed into markup. Each of these draws at a different angle, so none may be used. */
const CHEVRON_GLYPHS = ['⌄', '⌃', '▾', '▸', '▼', '▶', '▲', '›', '‹'];

/** Files where one of those characters is not a chevron: the Control key symbol in a hotkey label, and a breadcrumb separator in a sentence. */
const GLYPH_ALLOWED_FILES = new Set(['shared/input/hotkeyKeyLabels.ts', 'SetupAssistantWebComponents/src/components/permissions/PermissionPreflight.tsx']);

describe('the shared chevron is the only chevron', () => {
  const files = sourceFiles(WEB_COMPONENTS_ROOT).map((path) => ({ path: relative(WEB_COMPONENTS_ROOT, path), text: readFileSync(path, 'utf8') }));

  it('finds the web component sources it audits', () => {
    expect(files.length).toBeGreaterThan(500);
  });

  it('has no typed chevron character in any component', () => {
    const offenders = files
      .filter(({ path, text }) => !GLYPH_ALLOWED_FILES.has(path) && CHEVRON_GLYPHS.some((glyph) => text.includes(glyph)))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it('draws no chevron of its own: a component that defines a chevron function renders the shared one', () => {
    const offenders = files
      .filter(({ path, text }) => path !== 'shared/icons/Chevron.tsx' && /function Chevron[A-Za-z]*\(/.test(text) && !/shared\/icons\/Chevron'|\.\/Chevron'/.test(text))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });
});
