import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const SCOPE = 'html[data-surface-finish="metal_backdrop"]';

function ruleSelectors(css: string, declaration: string): string {
  const pattern = new RegExp(`([^{}]*)\\{\\s*${declaration}\\s*\\}`, 'g');
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(pattern)].map((match) => match[1]).join('\n');
}

describe('Voice Mode window surface finish', () => {
  const entry = readFileSync('src/entries/voice-mode-panel.tsx', 'utf8');
  const finishCss = readFileSync('src/styles/voice-mode-surface-finish.css', 'utf8');

  it('opts the window into the background-only metallic finish', () => {
    expect(entry).toContain("import '../styles/voice-mode-surface-finish.css'");
    expect(entry).toContain('enableBackdropSurfaceFinish()');
  });

  it('scopes every rule to the background-only finish', () => {
    expect(finishCss.split(SCOPE).length - 1).toBe((finishCss.match(/\{/g) ?? []).length);
  });

  it('clears the window header, content area, and footer while the card pane stays solid', () => {
    const cleared = ruleSelectors(finishCss, 'background: transparent;');
    const solid = ruleSelectors(finishCss, 'background: var\\(--background-primary\\);');
    expect(cleared).toContain('.basil-window-header');
    expect(cleared).toContain('.basil-window-content');
    expect(cleared).toContain('.vm-footer');
    expect(cleared).not.toContain('.vm-content');
    expect(solid).toContain('.vm-content');
  });
});
