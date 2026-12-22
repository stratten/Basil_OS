import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/styles/companion.css', 'utf8');

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(match, `missing ${selector} rule`).not.toBeNull();
  return match![1];
}

describe('Companion card header layout', () => {
  it('is one row of fixed slots that never wraps', () => {
    const header = rule('.companion-item-header');
    expect(header).toContain('display: grid');
    expect(header).toContain('grid-template-columns: 22px minmax(0, 1fr) auto 22px 22px');
    expect(header).not.toContain('wrap');
    const title = rule('.companion-item-header .companion-item-kind');
    expect(title).toContain('text-overflow: ellipsis');
    expect(title).toContain('overflow: hidden');
  });

  it('has no absolutely pinned dismiss button and no text link chip', () => {
    expect(css).not.toContain('.companion-link-chip');
    expect(css).not.toContain('position: absolute;\n  top: 0;\n  right: 0;');
  });

  it('no longer lays the Researched badge out inside the header', () => {
    expect(css).not.toContain('.companion-item-header > .companion-badge');
  });

  it('puts the Researched badge at the right end of the sources row', () => {
    const row = rule('.companion-item-evidence');
    expect(row).toContain('display: flex');
    expect(row).toContain('justify-content: space-between');
    expect(rule('.companion-item-evidence > .companion-badge')).toContain('margin-left: auto');
    expect(rule('.companion-item-evidence > .companion-citations')).toContain('flex: 1 1 auto');
  });

  it('truncates a folded note to a single line', () => {
    const preview = rule('.companion-item-preview');
    expect(preview).toContain('white-space: nowrap');
    expect(preview).toContain('text-overflow: ellipsis');
    expect(preview).toContain('overflow: hidden');
  });
});
