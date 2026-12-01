// @vitest-environment node
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '');
const CSS = stripComments(readFileSync(resolve(here, '../../styles/components/checkpoint-flow.css'), 'utf8'));

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&');
  const match = CSS.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`No rule for ${selector}`);
  return match[1];
}

describe('the question area of the input dialog does not clip the edge of what ends it', () => {
  it('keeps bottom padding inside the scrolling question area, so a fractional height cannot hide the details box border at the end of the scroll', () => {
    const region = rule('.checkpoint-flow-content--overlay .checkpoint-prompt-details');
    expect(region).toMatch(/overflow-y:\s*auto/);
    expect(region).toMatch(/padding-bottom:\s*var\(--padding-xs\)/);
  });

  it('keeps the space above the divider inside the scrolling answer area, so the answer box and its focus ring are not clipped and the space is not dead', () => {
    const region = rule('.checkpoint-flow-content--overlay .checkpoint-response-scroll-region');
    expect(region).toMatch(/overflow-y:\s*auto/);
    expect(region).toMatch(/padding-bottom:\s*var\(--padding-m\)/);
    expect(rule('.checkpoint-flow-content--overlay .checkpoint-response-controls')).toMatch(/gap:\s*0\s*;/);
  });

  it('leaves the inline card, which has no scrolling answer area, with its normal gap', () => {
    expect(rule('.checkpoint-response-controls')).toMatch(/gap:\s*var\(--padding-m\)/);
  });
});
