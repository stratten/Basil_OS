import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(resolve(here, 'transcription-widget.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = CSS.match(new RegExp(`(?:^|[;}])\\s*${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `a rule for ${selector}`).not.toBeNull();
  return match![1];
}

describe('full transcription widget padding contract', () => {
  it('declares the shared padding tokens it uses', () => {
    const root = rule(':root');
    expect(root).toMatch(/--padding-s:\s*8px/);
    expect(root).toMatch(/--padding-m:\s*12px/);
  });

  it('fills the window surface instead of shrinking inside it, because the window frame already insets the surface', () => {
    const full = rule('.transcription-widget--full');
    expect(full).toMatch(/width:\s*100%/);
    expect(full).toMatch(/height:\s*100%/);
    expect(full).not.toMatch(/calc\(100%/);
  });

  it('insets every interior row from the surface edge by the same medium padding', () => {
    expect(rule('.transcription-widget__header')).toMatch(/padding:\s*var\(--padding-m\)\s+var\(--padding-m\)\s+var\(--padding-s\)/);
    expect(rule('.transcription-body')).toMatch(/margin:\s*0\s+var\(--padding-m\)/);
    expect(rule('.transcription-widget__status-messages')).toMatch(/padding:\s*0\s+var\(--padding-m\)/);
    expect(rule('.transcription-widget__button-row')).toMatch(/padding:\s*var\(--padding-s\)\s+var\(--padding-m\)\s+var\(--padding-m\)/);
  });
});
