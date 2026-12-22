import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, '../view-header.css'), 'utf8');

describe('view picker styling', () => {
  it('sizes the selected view on the trigger button itself, because TokenizedSelect puts className there', () => {
    const start = css.indexOf('.tokenized-select__trigger.pensieve-view-picker__select {');
    expect(start, 'the size rule must be a compound selector on the trigger').toBeGreaterThanOrEqual(0);
    const body = css.slice(start, css.indexOf('}', start));
    expect(body).toContain('var(--font-size-footnote');
    expect(css).not.toContain('.pensieve-view-picker__select .tokenized-select__trigger');
  });
});
