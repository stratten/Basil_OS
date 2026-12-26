// @vitest-environment node
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string) => readFileSync(resolve(here, relative), 'utf8');
const css = read('../../styles/components/quit-jobs.css');
const finishCss = read('../../styles/quit-jobs-surface-finish.css');
const entry = read('../../entries/quit-jobs.tsx');
const html = read('../../entries/quit-jobs.html');
const app = read('./QuitJobsApp.tsx');
const frame = read('./QuitWindowFrame.tsx');
const row = read('./QuitJobRow.tsx');

const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '');

describe('The Quit window is drawn like every other Basil web window', () => {
  it('uses the shared frame, border, header, move handle, and close control', () => {
    expect(frame).toContain('basil-webkit-window-frame');
    expect(frame).toContain('basil-webkit-window-surface');
    expect(frame).toContain('basil-window-header window-move-host');
    expect(frame).toContain('<WindowMoveHandle />');
    expect(frame).toContain('<WindowControlButton');
    expect(css).toContain("@import '../../../../shared/windowChrome/webkit-window-chrome.css';");
    expect(css).toContain("@import '../../../../shared/windowChrome/basil-window-chrome.css';");
  });

  it('has a transparent page, so the frame draws the rounded corners and border strokes', () => {
    expect(html).toMatch(/html, body \{[^}]*background: transparent;/);
    expect(stripComments(css)).not.toMatch(/(?:^|\n)\s*(?:html|body)\b/);
  });

  it('draws its rows like the tray and its buttons like every dialog', () => {
    expect(css).toContain("@import './background-jobs.css';");
    expect(css).toContain("@import '../../../../shared/dialogs/basil-modal-dialog.css';");
    for (const rowClass of ['background-job__line', 'background-job__label', 'background-job__tag', 'background-job__elapsed', 'background-job__output-text']) {
      expect(row).toContain(rowClass);
    }
    expect(app).toContain('basil-modal-button basil-modal-button--quiet');
    expect(app).toContain('basil-modal-link');
  });

  it('never sets a font weight and never hard-codes a color, a font, or a one-sided border', () => {
    const rules = stripComments(css);
    expect(rules).not.toMatch(/font-weight/);
    expect(rules).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    expect(rules).not.toMatch(/font-family:\s*(?!var\()\S/);
    expect(rules).not.toMatch(/border-(?:left|right|inline-start|inline-end|block-start)\s*:/);
    expect(rules).not.toMatch(/box-shadow:\s*inset/);
    for (const declaration of rules.match(/border-top\s*:[^;]+;/g) ?? []) {
      expect(declaration).toContain('var(--border-thin)');
    }
  });

  it('is one outlined, softly glowing card on the primary background, with an outlined, unfilled action button', () => {
    const rules = stripComments(css);
    const body = rules.match(/\.quit-jobs__body \{[^}]*\}/)![0];
    expect(body).toContain('background: var(--background-primary);');
    expect(body).not.toContain('--background-secondary');
    const edge = rules.match(/\.basil-webkit-window-frame:has\(> \.quit-jobs-window\)::before \{[^}]*\}/)![0];
    expect(edge).toContain('0 0 0 var(--border-thin) var(--secondary)');
    expect(edge).toContain('color-mix(in srgb, var(--secondary)');
    // The window takes its action button from the shared dialog style, which is outlined for every dialog, so it needs no override of its own.
    expect(rules).not.toContain('.basil-modal-button');
    const dialogCss = stripComments(read('../../../../shared/dialogs/basil-modal-dialog.css'));
    const action = dialogCss.match(/\.basil-modal-button \{[^}]*\}/)![0];
    expect(action).toContain('border: var(--border-thin) solid var(--secondary);');
    expect(action).toContain('background: transparent;');
  });

  it('opts into the background-only metallic finish and clears only the window chrome', () => {
    expect(entry).toContain("import '../styles/quit-jobs-surface-finish.css';");
    expect(entry).toContain('enableBackdropSurfaceFinish();');
    expect(finishCss).toContain('html[data-surface-finish="metal_backdrop"] :is(');
    expect(finishCss).toContain('.quit-jobs-window .basil-window-header');
    expect(finishCss).toContain('.quit-jobs__footer');
    expect(finishCss).not.toContain('.quit-jobs__body');
    expect(finishCss).not.toContain('.background-job');
    expect(finishCss.match(/html\[data-surface-finish=/g)).toHaveLength(1);
  });
});
