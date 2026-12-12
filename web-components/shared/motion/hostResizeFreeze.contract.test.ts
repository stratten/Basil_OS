// @vitest-environment node

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('host resize freeze stylesheet', () => {
  const css = readFileSync(fileURLToPath(new URL('./host-resize-freeze.css', import.meta.url)), 'utf8');
  const rule = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    return css.slice(start, css.indexOf('}', start));
  };

  it('never fixes the width or flex of the region itself, so a panel sliding in beside it still pushes it narrower smoothly', () => {
    const region = rule('[data-host-resize-pinned]');
    expect(region).not.toMatch(/\bwidth\s*:/);
    expect(region).not.toMatch(/\bflex\s*:/);
  });

  it('holds only the direct children at the held width', () => {
    const children = rule('[data-host-resize-pinned] > *');
    expect(children).toContain('width: var(--host-resize-pinned-width)');
  });

  it('clips the region so held contents wider than the region are cropped', () => {
    expect(rule('[data-host-resize-pinned]')).toContain('overflow: clip');
  });

  it('fades out at once and fades back in after a short beat, both slower than the quick token', () => {
    expect(rule('[data-host-resize-pinned]')).toMatch(/transition: opacity calc\(var\(--motion-move, 400ms\) \* 0\.75\)/);
    expect(rule('[data-host-resize-region]')).toMatch(/transition: opacity calc\(var\(--motion-move, 400ms\) \* 0\.95\) [^;]+ calc\(var\(--motion-quick, 150ms\) \* 0\.4\)/);
  });
});
