// @vitest-environment node
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string) => readFileSync(resolve(here, relative), 'utf8');
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '');

const SURFACE = read('../../app/AgentTaskDetailSurface.tsx');
const CSS = stripComments(read('../../styles/components/detail-tray/checklist-decisions.css'));

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = CSS.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `a rule for ${selector}`).not.toBeNull();
  return match![1];
}

describe('decisions dock placement and sizing contract', () => {
  it('sits under the activity card, outside the scrolling body that the result content draws', () => {
    const afterResult = SURFACE.slice(SURFACE.indexOf('afterResult={('), SURFACE.indexOf('<DecisionsDock'));
    expect(SURFACE.indexOf('<DecisionsDock')).toBeGreaterThan(SURFACE.indexOf('afterResult={('));
    // The last thing in the result content's own slot closes before the dock begins, so the dock is a sibling of the content and not a part of it.
    expect(afterResult).toMatch(/<\/>\s*\)\}\s*\/>\s*\{\/\*[\s\S]*?\*\/\}\s*$/);
    expect(SURFACE.match(/<DecisionsDock/g)).toHaveLength(1);
  });

  it('caps the dock and scrolls its body inside it, under a header that stays', () => {
    expect(rule('.decisions-dock')).toMatch(/max-height:\s*50vh/);
    expect(rule('.decisions-dock')).toMatch(/flex-direction:\s*column/);
    expect(rule('.decisions-dock__body')).toMatch(/overflow-y:\s*auto/);
    expect(rule('.decisions-dock__body')).toMatch(/min-height:\s*0/);
    expect(rule('.decisions-dock__header')).toMatch(/flex:\s*0 0 auto/);
  });

  it('lets the cap reach the body through the fold region, which still clips and never scrolls itself', () => {
    expect(rule('.decisions-dock__fold.basil-collapsible-region')).toMatch(/min-height:\s*0/);
    expect(rule('.decisions-dock__fold.basil-collapsible-region')).toMatch(/overflow:\s*clip/);
    expect(rule('.decisions-dock-region.basil-collapsible-region')).toMatch(/overflow:\s*clip/);
  });

  it('keeps the side margins and the gap below as padding inside the region, so they ease with it', () => {
    expect(rule('.decisions-dock-region > .basil-collapsible-region__content')).toMatch(/padding:\s*0 var\(--padding-l\) var\(--padding-s\)/);
  });

  it('anchors the actions to the bottom of the card that fills the reserved room', () => {
    expect(rule('.decisions__list--reserved > .decision-card')).toMatch(/flex:\s*1 1 auto/);
    expect(rule('.decisions__list--reserved .decision-card__actions')).toMatch(/margin-top:\s*auto/);
  });

  it('floats the actions of the one card on show at the foot of the scroll, just above the staged-answers bar, in the card background and inside the card', () => {
    const actions = rule('.decisions__list--single .decision-card__actions');
    expect(actions).toMatch(/position:\s*sticky/);
    // The bar's measured height includes the padding strip above it, which the row's own bottom padding covers, so the buttons sit one step above the bar and not two. It never goes below 0, which is where the row rests when nothing is staged.
    expect(actions).toMatch(/bottom:\s*max\(0px, calc\(var\(--decisions-footer-offset, 0px\) - var\(--padding-s\)\)\)/);
    expect(actions).toMatch(/background:\s*inherit/);
    expect(actions).toMatch(/margin-bottom:\s*calc\(var\(--padding-s\) \* -1\)/);
    expect(rule('.decisions__submit-region')).toMatch(/position:\s*sticky/);
    expect(rule('.decisions__submit-region')).toMatch(/bottom:\s*0/);
    expect(Number(rule('.decisions__submit-region').match(/z-index:\s*(\d+)/)![1])).toBeGreaterThan(Number(actions.match(/z-index:\s*(\d+)/)![1]));
  });

  it('pins the actions only in the one-at-a-time view, never in the list of every decision', () => {
    expect(CSS).not.toMatch(/(?:^|\})\s*\.decision-card__actions\s*\{[^}]*position:\s*sticky/);
    expect(CSS).not.toMatch(/\.decisions__list(?!--)[^{,]*\.decision-card__actions\s*\{[^}]*position:\s*sticky/);
  });

  it('lets the proposal text hand the scroll on to the panel instead of containing it', () => {
    expect(rule('.decision-card .decision-card__markdown')).toMatch(/overscroll-behavior:\s*auto/);
  });

  it('keeps the hidden measuring copies out of sight, out of reach, and out of what scrolls', () => {
    const measure = rule('.decisions__measure');
    expect(measure).toMatch(/position:\s*absolute/);
    expect(measure).toMatch(/height:\s*0/);
    expect(measure).toMatch(/overflow:\s*hidden/);
    expect(measure).toMatch(/visibility:\s*hidden/);
    expect(measure).toMatch(/pointer-events:\s*none/);
  });
});
