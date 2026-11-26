// @vitest-environment node
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string) => readFileSync(resolve(here, relative), 'utf8');
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '');

const CSS = stripComments(read('../../styles/components/overlays-and-approvals.css'));
const COMPONENT = read('ApprovalSetOverlay.tsx');

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&');
  const match = CSS.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`No rule for ${selector}`);
  return match[1];
}

describe('the stacked approval card keeps its button row outside the scrolling area', () => {
  it('makes the card a frame that never scrolls, so nothing can sit behind the row', () => {
    const frame = rule('.overlay-card.approval-set-frame');
    expect(frame).toMatch(/display:\s*flex/);
    expect(frame).toMatch(/flex-direction:\s*column/);
    expect(frame).toMatch(/max-height:\s*82vh/);
    expect(frame).toMatch(/overflow:\s*hidden/);
    expect(frame).not.toMatch(/overflow-y:\s*auto/);
  });

  it('scrolls only the list between the title and the row', () => {
    const scroller = rule('.approval-set-scroller');
    expect(scroller).toMatch(/overflow-y:\s*auto/);
    expect(scroller).toMatch(/min-height:\s*0/);
    expect(scroller).toMatch(/flex:\s*1 1 auto/);
  });

  it('holds the row in place by layout rather than by sticky positioning', () => {
    const footer = rule('.approval-set-footer');
    expect(footer).toMatch(/flex:\s*0 0 auto/);
    expect(footer).not.toMatch(/position:\s*sticky/);
  });

  it('keeps the layout out of inline styles on the frame and the list', () => {
    const start = COMPONENT.indexOf('approval-set-frame');
    const end = COMPONENT.lastIndexOf('<DecisionActions className="approval-set-footer">');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(COMPONENT.slice(start, end)).not.toContain('style=');
  });
});

describe('every approval card is the same width whatever it holds', () => {
  it('gives a single card and the stacked frame one width rule that does not depend on content', () => {
    const shared = rule('.overlay-card.approval-card,\n.overlay-card.approval-set-frame');
    expect(shared).toMatch(/width:\s*min\(720px,\s*calc\(100% - 2 \* var\(--padding-l\)\)\)/);
    expect(shared).toMatch(/max-width:\s*none/);
    expect(shared).toMatch(/box-sizing:\s*border-box/);
  });

  it('keeps the old per-frame viewport clamp off the frame', () => {
    expect(rule('.overlay-card.approval-set-frame')).not.toMatch(/max-width/);
  });

  it('makes a card inside a stack fill the frame', () => {
    expect(rule('.approval-set-card .overlay-card.approval-card')).toMatch(/width:\s*100%/);
  });

  it('lets a card inside a stack take its full height instead of the standalone 90% cap and its own scroll, which hid the button row', () => {
    const stacked = rule('.approval-set-card .overlay-card.approval-card');
    expect(stacked).toMatch(/max-height:\s*none/);
    expect(stacked).toMatch(/overflow:\s*visible/);
  });

  it('no longer sets a width or a content-dependent cap on the card from the component', () => {
    const overlay = readFileSync(resolve(here, 'ApprovalOverlay.tsx'), 'utf8');
    expect(overlay).not.toContain('showWideCard');
    expect(overlay).not.toMatch(/style=\{\{\s*maxWidth/);
    expect(overlay).toContain('overlay-card approval-card');
    expect(overlay).toMatch(/data-preferred-content-width=\{inline \? undefined : APPROVAL_PREFERRED_WIDTH_PX\}/);
  });
});

describe('approvals embedded in the task are cards in the page', () => {
  it('takes the width of the column, grows with its content and is not a popup', () => {
    const inline = rule('.overlay-card.approval-card--inline,\n.overlay-card.approval-inline-set');
    expect(inline).toMatch(/width:\s*100%/);
    expect(inline).toMatch(/max-width:\s*none/);
    expect(inline).toMatch(/max-height:\s*none/);
    expect(inline).toMatch(/overflow:\s*visible/);
    expect(inline).toMatch(/box-shadow:\s*none/);
    expect(inline).toMatch(/border-color:\s*var\(--warning-base\)/);
  });

  it('comes after the popup width rule, because equal specificity is settled by order', () => {
    const raw = readFileSync(resolve(here, '../../styles/components/overlays-and-approvals.css'), 'utf8');
    expect(raw.indexOf('.overlay-card.approval-card--inline,')).toBeGreaterThan(raw.indexOf('.overlay-card.approval-card,\n.overlay-card.approval-set-frame'));
  });

  it('claims no window size when it is embedded', () => {
    const overlay = readFileSync(resolve(here, 'ApprovalOverlay.tsx'), 'utf8');
    expect(overlay).toMatch(/data-agent-desk-interactive-overlay=\{inline \? undefined : 'true'\}/);
  });
});
