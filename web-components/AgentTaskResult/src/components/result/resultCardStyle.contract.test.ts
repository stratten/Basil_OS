// @vitest-environment node
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const styles = resolve(here, '../../styles/components');
const resultCardCss = readFileSync(resolve(styles, 'result-card.css'), 'utf8');
const interactionCss = readFileSync(resolve(styles, 'interaction-exchange.css'), 'utf8');
const componentsCss = readFileSync(resolve(here, '../../styles/components.css'), 'utf8');

function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(match, `${selector} rule`).not.toBeNull();
  return match![1];
}

describe('hierarchy of the Result and the folded Reasoning and requests row', () => {
  it('draws the Result in the shared emphasis accent, the same hue as the folded row, with no accent of its own', () => {
    const resultCard = rule(resultCardCss, '.result-card');
    expect(resultCard).not.toContain('--emphasis-accent');
    expect(resultCard).not.toContain('--emphasis-glow-strength');
    expect(resultCardCss).not.toContain('var(--primary)');
  });

  it('dims the folded row by blending its accent toward the page and softening its glow', () => {
    const row = rule(interactionCss, '.earlier-work-row');
    expect(row).toMatch(/--emphasis-accent:\s*color-mix\(in srgb, var\(--secondary\) \d+%, var\(--background-primary\)\)/);
    expect(row).toMatch(/--emphasis-glow-strength:\s*[1-9]%/);
  });

  it('loads the row rules after the shared emphasis rules, so the dimming wins', () => {
    expect(componentsCss.indexOf('emphasis-card.css')).toBeGreaterThan(-1);
    expect(componentsCss.indexOf('interaction-exchange.css')).toBeGreaterThan(componentsCss.indexOf('emphasis-card.css'));
  });
});
