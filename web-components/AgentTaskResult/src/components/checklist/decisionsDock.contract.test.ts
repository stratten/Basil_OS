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

  it('lets the answer box take the spare height of a card that is shorter than the reserved room, whether it is the text-only box or the Other box', () => {
    // One grouped rule, so it is found by the block that holds the last selector in the group.
    const block = CSS.match(/(?:^|\})\s*([^{}]*\.checkpoint-clarification-input)\s*\{([^}]*)\}/g)
      ?.map(found => found.replace(/^\}/, ''))
      .find(found => found.includes('.decisions__list--reserved > .decision-card > .checkpoint-choice-with-clarification'));
    expect(block, 'a grouped rule for the reserved answer box').toBeDefined();
    const [selectors, declarations] = block!.split('{');
    for (const selector of [
      '.decisions__list--reserved > .decision-card > .checkpoint-clarification-input',
      '.decisions__list--reserved > .decision-card > .checkpoint-choice-with-clarification',
      '.decisions__list--reserved > .decision-card > .checkpoint-choice-with-clarification > .checkpoint-clarification',
      '.decisions__list--reserved > .decision-card > .checkpoint-choice-with-clarification > .checkpoint-clarification > .checkpoint-clarification-input',
    ]) {
      expect(selectors.split(',').map(part => part.trim()), selector).toContain(selector);
    }
    expect(declarations).toMatch(/flex:\s*1 1 auto/);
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

  it('insets the dock by the same vertical amount as the other cards docked at the foot of the task', () => {
    // The dock's step is that inset less the frame's own pixel, so the outer edge to the first button is exactly the shared inset.
    expect(rule('.decisions-dock')).toMatch(/--decisions-dock-gap:\s*calc\(var\(--bottom-dock-padding-y, [^)]*\)[^;]*\) - var\(--border-thin\)\);/);
    expect(rule('.decisions-dock')).toMatch(/padding:\s*var\(--decisions-dock-gap\) 0;/);
    const shared = readFileSync(resolve(here, '../../styles/components/result-content.css'), 'utf8');
    expect(shared).toMatch(/--bottom-dock-padding-y:\s*calc\(var\(--padding-xs\) \+ 2px\)/);
    for (const file of ['progress-and-workflow.css', 'background-jobs.css', 'checkpoint-flow.css', 'input-and-followup.css']) {
      expect(read(`../../styles/components/${file}`), file).toContain('var(--bottom-dock-padding-y');
    }
  });

  it('closes the header off with a hairline and room below it, so scrolling cards never touch the header buttons', () => {
    const body = rule('.decisions-dock__body');
    expect(body).toMatch(/border-top:\s*var\(--border-thin\) solid color-mix\(in srgb, var\(--secondary\) 30%, transparent\)/);
    expect(body).toMatch(/margin:\s*var\(--decisions-dock-gap\) 0 0;/);
  });

  it('runs the header line the full width of the dock, with the cards kept where they were by side padding', () => {
    // The fold region around the body clips whatever spills out of it, so the line cannot use negative margins: the frame has no side padding, and the header and the body carry their own.
    expect(rule('.decisions-dock')).toMatch(/padding:[^;]*\)\s+0;/);
    expect(rule('.decisions-dock__header')).toMatch(/padding-inline:\s*var\(--padding-m\)/);
    expect(rule('.decisions-dock__body')).toMatch(/padding:\s*var\(--decisions-dock-gap\) var\(--padding-m\) 0/);
    expect(rule('.decisions-dock__body')).not.toMatch(/margin:[^;]*-1/);
  });

  it('puts the same hairline above the floating action buttons, running the full width of the card', () => {
    const actions = rule('.decisions__list--single .decision-card__actions');
    expect(actions).toMatch(/border-top:\s*var\(--border-thin\) solid color-mix\(in srgb, var\(--secondary\) 30%, transparent\)/);
    expect(actions).toMatch(/margin-inline:\s*calc\(var\(--padding-m\) \* -1\)/);
    expect(actions).toMatch(/padding-inline:\s*var\(--padding-m\)/);
    expect(rule('.decision-card')).toMatch(/padding:\s*var\(--padding-s\) var\(--padding-m\)/);
    // The row's square fill follows the card's inner curve, so it never paints over the card's rounded border.
    expect(actions).toMatch(/border-radius:\s*0 0 calc\(var\(--corner-radius-small\) - var\(--border-thin\)\) calc\(var\(--corner-radius-small\) - var\(--border-thin\)\)/);
  });

  it('keeps the Handled row from stacking its own padding on the frame\'s, so the foot of the dock is no looser than its top', () => {
    const handled = rule('.decisions-dock .decisions-handled__header');
    expect(handled).toMatch(/padding:\s*var\(--decisions-dock-gap\) var\(--padding-s\) 0;/);
  });

  it('reads from large to small: the item the decision is about, then the question, then what Basil proposes', () => {
    expect(rule('.decision-card__title')).toMatch(/font-size:\s*var\(--font-size-headline\)/);
    expect(rule('.decision-card__prompt')).toMatch(/font-size:\s*var\(--font-size-body\)/);
    expect(rule('.decision-card .decision-card__markdown')).toMatch(/font-size:\s*var\(--font-size-callout\)/);
  });

  it('draws the subject as a header band that runs the full width of the card, under a hairline', () => {
    const header = rule('.decision-card__header');
    expect(header).toMatch(/margin:\s*calc\(var\(--padding-s\) \* -1\) calc\(var\(--padding-m\) \* -1\)/);
    expect(header).toMatch(/border-bottom:\s*var\(--border-thin\) solid/);
    expect(header).toMatch(/border-radius:\s*calc\(var\(--corner-radius-small\) - var\(--border-thin\)\) calc\(var\(--corner-radius-small\) - var\(--border-thin\)\) 0 0/);
  });

  it('keeps the question and its caveat together and sets the card\'s groups apart with a larger gap', () => {
    expect(rule('.decision-card')).toMatch(/gap:\s*var\(--padding-m\)/);
    expect(rule('.decision-card__ask')).toMatch(/gap:\s*var\(--padding-xs\)/);
    expect(rule('.decision-card__reason')).toMatch(/font-family:\s*var\(--font-family-medium\)/);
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
