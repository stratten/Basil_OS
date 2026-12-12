// @vitest-environment node

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('modals over the agent task look like the shared Basil modal', () => {
  const css = readFileSync(fileURLToPath(new URL('./components/overlays-and-approvals.css', import.meta.url)), 'utf8');
  const components = readFileSync(fileURLToPath(new URL('./components.css', import.meta.url)), 'utf8');

  /** The last rule that ends with the selector, so a later, more specific variant is not mistaken for the base rule. */
  function rule(selector: string): string {
    const start = css.lastIndexOf(`\n${selector} {`);
    expect(start, `rule for ${selector}`).toBeGreaterThanOrEqual(0);
    return css.slice(start, css.indexOf('}', start));
  }

  it('loads the shared modal tokens through the shared modal stylesheet', () => {
    expect(components).toContain("@import '../../../shared/dialogs/basil-modal-dialog.css'");
  });

  it('dims and blurs the pane behind an overlay with the shared scrim, not a flat color of its own', () => {
    const backdrop = rule('.overlay-backdrop');
    expect(backdrop).toContain('background: var(--modal-scrim-background)');
    expect(backdrop).toContain('backdrop-filter: var(--modal-scrim-blur)');
    expect(backdrop).toContain('-webkit-backdrop-filter: var(--modal-scrim-blur)');
    expect(css).not.toMatch(/rgba\(0, 0, 0/);
  });

  it('outlines an overlay card with the shared modal border color', () => {
    expect(rule('.overlay-card')).toContain('border: var(--border-thin) solid var(--modal-card-border-color)');
  });

  it('leaves the docked approval strip unblurred, because it is not a modal and the thread stays usable under it', () => {
    const docked = rule('.overlay-backdrop.overlay-backdrop--docked');
    expect(docked).toContain('background: transparent');
    expect(docked).toContain('backdrop-filter: none');
  });
});
