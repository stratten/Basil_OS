import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(__dirname, '..', 'ConstellationView.css'), 'utf8');
const source = readFileSync(join(__dirname, '..', 'Constellation3dCanvas.tsx'), 'utf8');

function ruleBody(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, `${selector} rule exists`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

describe('the 3D map bottom bar', () => {
  it('holds the footer and the key in one bar that wraps, so the key cannot cover the footer', () => {
    const bar = ruleBody('.constellation-3d-bottom-bar');
    expect(bar).toContain('display: flex;');
    expect(bar).toContain('flex-wrap: wrap;');
    expect(bar).toContain('justify-content: space-between;');
    const barStart = source.indexOf('className="constellation-3d-bottom-bar"');
    const footer = source.indexOf('className="constellation-3d-footer"');
    const legend = source.indexOf('<ConstellationLegend');
    expect(barStart).toBeGreaterThan(0);
    expect(footer).toBeGreaterThan(barStart);
    expect(legend).toBeGreaterThan(footer);
  });

  it('puts the key in the flow of the bar and lets the footer and key wrap their own contents', () => {
    expect(ruleBody('.constellation-3d-bottom-bar .constellation-legend')).toContain('position: static;');
    expect(ruleBody('.constellation-3d-bottom-bar .constellation-legend')).toContain('max-width: 100%;');
    expect(ruleBody('.constellation-3d-footer')).toContain('flex-wrap: wrap;');
    expect(ruleBody('.constellation-3d-footer')).not.toContain('position: absolute;');
  });

  it('leaves the key floating in the corner where there is no bar, as on the 2D map', () => {
    expect(ruleBody('.constellation-legend')).toContain('position: absolute;');
  });
});
