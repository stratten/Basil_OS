import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const analysisCss = readFileSync('src/styles/meeting-analysis.css', 'utf8');
const combineCss = readFileSync('src/styles/meeting-combine-proposals.css', 'utf8');

function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(match, `missing ${selector} rule`).not.toBeNull();
  return match![1];
}

function mixPercent(declarations: string, property: string): number {
  const match = new RegExp(`${property}:[^;]*?(\\d+)%`).exec(declarations);
  expect(match, `no percentage in ${property}`).not.toBeNull();
  return Number(match![1]);
}

describe('To-Do suggestion card borders', () => {
  const card = rule(analysisCss, '.meeting-proposal-card');
  const needs = rule(analysisCss, '.meeting-proposal-missing-info');
  const task = rule(analysisCss, '.meeting-proposal-agent-task');

  it('gives the Needs note an even one-pixel border with no thicker edge on one side', () => {
    expect(needs).toContain('border: var(--border-thin, 1px) solid');
    expect(needs).not.toMatch(/inset\s+\d+px/);
    expect(needs).not.toMatch(/border-(left|top|inline-start|block-start)/);
  });

  it('matches the Needs note border to the proposed task border in width and strength', () => {
    expect(task).toContain('border: var(--border-thin, 1px) solid');
    expect(mixPercent(needs, 'border')).toBe(mixPercent(task, 'border'));
  });

  it('makes the border around the whole card stronger than either inner panel and still one pixel', () => {
    expect(card).toContain('border: var(--border-thin, 1px) solid');
    expect(mixPercent(card, 'border')).toBeGreaterThan(mixPercent(needs, 'border'));
    expect(mixPercent(card, 'border')).toBeGreaterThan(mixPercent(task, 'border'));
  });
});

describe('combine bar', () => {
  it('sticks to the top of the scrolling list with an opaque fill so it stays in view while ticking cards', () => {
    const bar = rule(combineCss, '.meeting-combine-bar');
    expect(bar).toContain('position: sticky');
    expect(bar).toMatch(/top:\s*var\(--padding-s\)/);
    expect(bar).toMatch(/z-index:\s*\d+/);
  });
});
