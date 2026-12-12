// @vitest-environment node

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('run panel to rail handoff when the panel closes', () => {
  const css = readFileSync(fileURLToPath(new URL('./components/detail-tray/execution-detail-tray.css', import.meta.url)), 'utf8');

  /** The last rule that ends with the selector, so a later override wins over an earlier combined rule. */
  function rule(selector: string): string {
    const start = css.lastIndexOf(`${selector} {`);
    expect(start, `rule for ${selector}`).toBeGreaterThanOrEqual(0);
    return css.slice(start, css.indexOf('}', start));
  }

  it('keeps the closing panel opaque so its border travels to the rail instead of fading near the middle of the window', () => {
    expect(rule(".execution-detail-tray[data-presence-phase='exiting']")).toContain('opacity: 1');
  });

  it('still fades the panel in from nothing when it opens', () => {
    expect(rule(".execution-detail-tray[data-presence-phase='entering'],\n.execution-detail-tray[data-presence-phase='exiting']")).toContain('opacity: 0');
  });

  it('keeps the rail border hidden until the bordered panel is gone, so only one border moves', () => {
    const handoff = rule(".execution-detail-tray:not(.execution-detail-tray--run-card)[data-presence-phase='exiting'] ~ .agent-run-rail-presence .agent-run-rail");
    expect(handoff).toContain('border-left-color: transparent');
  });

  it('keeps the closing panel contents fading', () => {
    expect(css).toMatch(/\[data-presence-phase='exiting'\] > :not\(\.detail-tray-resize-handle\) \{\s*opacity: 0;/);
  });
});
