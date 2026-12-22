import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, '../graph-entity-reply.css'), 'utf8');

function ruleBody(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `missing rule for ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

describe('reply box styling', () => {
  it('gives the textarea a theme background instead of the browser field color', () => {
    const body = ruleBody('.graph-entity-reply .graph-entity-reply__textarea');
    expect(body).toContain('background: transparent;');
    expect(body).toContain('border: 0;');
    expect(body).toContain('color: var(--text-primary);');
  });

  it('puts the border and theme fill on the text field alone, with canonical tokens only', () => {
    const body = ruleBody('.graph-entity-reply .rich-text-composer-editor-shell');
    expect(body).toContain('background: var(--background-primary);');
    expect(body).toContain('var(--border-thin, 1px)');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('leaves the composer around the field and the buttons without a border, so the buttons sit outside the outline', () => {
    const body = ruleBody('.graph-entity-reply .rich-text-composer');
    expect(body).toContain('border: 0;');
    expect(body).toContain('overflow: visible;');
    expect(ruleBody('.graph-entity-reply__actions')).toContain('padding: 2px 2px 0;');
  });

  it('draws the details as their own bordered scroll box in the question\'s type size', () => {
    const body = ruleBody('.graph-entity-reply__details');
    expect(body).toContain('overflow-y: auto;');
    expect(body).toContain('var(--border-thin, 1px)');
    expect(ruleBody('.graph-entity-reply__details .home-markdown')).toContain('font-size: inherit;');
  });
});
