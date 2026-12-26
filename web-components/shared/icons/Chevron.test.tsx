import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CHEVRON_APEX_DEGREES, CHEVRON_PATH, Chevron } from './Chevron';

function apexDegrees(path: string): number {
  const [a, b, c] = path.match(/-?\d+(\.\d+)?/g)!.map(Number).reduce<number[][]>((points, value, index, all) => {
    if (index % 2 === 0) points.push([value, all[index + 1]]);
    return points;
  }, []);
  const left = [a[0] - b[0], a[1] - b[1]];
  const right = [c[0] - b[0], c[1] - b[1]];
  const cosine = (left[0] * right[0] + left[1] * right[1]) / (Math.hypot(...left) * Math.hypot(...right));
  return (Math.acos(cosine) * 180) / Math.PI;
}

describe('Chevron', () => {
  it('is drawn wider than a right angle, and nowhere near the pointy glyph it replaces', () => {
    expect(CHEVRON_APEX_DEGREES).toBeGreaterThan(90);
    expect(apexDegrees(CHEVRON_PATH)).toBeGreaterThan(98);
    expect(apexDegrees(CHEVRON_PATH)).toBeLessThan(102);
  });

  it('turns the one drawing into each direction', () => {
    expect(renderToStaticMarkup(<Chevron direction="down" />)).toContain('rotate(0deg)');
    expect(renderToStaticMarkup(<Chevron direction="right" />)).toContain('rotate(-90deg)');
    expect(renderToStaticMarkup(<Chevron direction="up" />)).toContain('rotate(180deg)');
    expect(renderToStaticMarkup(<Chevron direction="left" />)).toContain('rotate(90deg)');
  });

  it('is hidden from assistive technology, scales with the text, and takes its color from the surrounding text by default', () => {
    const markup = renderToStaticMarkup(<Chevron size={12} />);
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain('calc(12px * var(--text-scale, 1))');
    expect(markup).toContain('stroke="currentColor"');
  });
});
