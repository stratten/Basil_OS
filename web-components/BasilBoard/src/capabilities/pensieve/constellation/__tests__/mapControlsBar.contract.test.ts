import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const controlsCss = readFileSync(resolve(__dirname, '../constellation-map-controls.css'), 'utf8');
const viewTsx = readFileSync(resolve(__dirname, '../ConstellationView.tsx'), 'utf8');

function rule(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `rule ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

describe('map navigation bar', () => {
  it('is a row of its own in the normal flow, not an overlay on the canvas', () => {
    const bar = rule(controlsCss, '.constellation-map-controls');
    expect(bar).not.toContain('position: absolute');
    expect(bar).toContain('flex: 0 0 auto');
  });

  it('stays on one line instead of wrapping into rows', () => {
    const bar = rule(controlsCss, '.constellation-map-controls');
    expect(bar).toContain('flex-wrap: nowrap');
    expect(bar).toContain('overflow-x: auto');
  });

  it('is rendered above the stage, outside the viewport that holds the canvas', () => {
    const controls = viewTsx.indexOf('<ConstellationMapControls');
    const stage = viewTsx.indexOf('className="constellation-stage"');
    const viewport = viewTsx.indexOf('className="constellation-viewport"');
    expect(controls).toBeGreaterThan(0);
    expect(controls).toBeLessThan(stage);
    expect(controls).toBeLessThan(viewport);
  });
});
