// @vitest-environment node
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const shellCss = readFileSync(resolve(here, './components/shell-and-sidebar.css'), 'utf8');
const trayCss = readFileSync(resolve(here, './components/detail-tray/execution-detail-tray.css'), 'utf8');
const railCss = readFileSync(resolve(here, './components/detail-tray/agent-run-rail.css'), 'utf8');

function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\:>]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(match, `${selector} rule`).not.toBeNull();
  return match![1];
}

describe('The window header has one bottom hairline that meets the right-hand panels', () => {
  const body = rule(shellCss, '.widget-root:not(.widget-root--embedded) > .widget-body');

  it('draws the line as an even hairline in the same width and color the right-hand panels use for their left border', () => {
    expect(body).toMatch(/border-top:\s*var\(--border-thin\)\s+solid\s+var\(--separator-color\)/);
    expect(rule(railCss, '.agent-run-rail')).toMatch(/border-left:\s*var\(--border-thin\)\s+solid\s+var\(--separator-color\)/);
    expect(rule(trayCss, '.execution-detail-tray')).toMatch(/border-left:\s*var\(--border-thin\)\s+solid\s+var\(--separator-color\)/);
  });

  it('drops the sidebar and detail tray top borders in the full window so the line is never doubled', () => {
    const block = /\.widget-root:not\(\.widget-root--embedded\) > \.widget-body \.sidebar\.collapsed,\s*\.widget-root:not\(\.widget-root--embedded\) > \.widget-body \.sidebar\.expanded,\s*\.widget-root:not\(\.widget-root--embedded\) > \.widget-body \.execution-detail-tray\s*\{([^}]*)\}/.exec(shellCss);
    expect(block, 'sidebar and tray top border override').not.toBeNull();
    expect(block![1]).toMatch(/border-top:\s*0;/);
  });
});
