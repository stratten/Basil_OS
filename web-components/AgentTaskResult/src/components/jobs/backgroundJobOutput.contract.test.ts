// @vitest-environment node

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('background job output stylesheet', () => {
  const css = readFileSync(fileURLToPath(new URL('../../styles/components/background-job-output.css', import.meta.url)), 'utf8');

  it('leaves the backdrop, card and buttons to the shared Basil modal', () => {
    expect(css).not.toContain('position: fixed');
    expect(css).not.toContain('.job-output-backdrop');
    expect(css).not.toContain('backdrop-filter');
    expect(css).not.toContain('box-shadow');
  });

  it('never outlines anything in the text color, which is white in a dark theme', () => {
    expect(css).not.toMatch(/border[a-z-]*:[^;]*solid var\(--text-primary\)/);
  });

  it('draws the log box with the separator hairline on the secondary background', () => {
    expect(css).toContain('border: var(--border-thin) solid var(--separator-color)');
    expect(css).toContain('background: var(--background-secondary)');
  });
});
