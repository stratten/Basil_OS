// @vitest-environment node
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string) => readFileSync(resolve(here, relative), 'utf8');

const trayCss = read('../../styles/components/detail-tray/execution-detail-tray.css');
const mapCss = read('../../styles/components/detail-tray/agent-run-map.css');
const panelCss = read('../../styles/components/detail-tray/run-overview-panel.css');
const entryCss = read('../../styles/components.css');

function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(match, `${selector} rule`).not.toBeNull();
  return match![1];
}

describe('Run overview layout contract', () => {
  it('no longer assumes a fixed offset from the viewport, which cut off the last row of a long run', () => {
    expect(trayCss).not.toMatch(/calc\(100vh\s*-\s*7rem\)/);
    expect(mapCss).not.toMatch(/calc\(100vh\s*-\s*7rem\)/);
  });

  it('bounds the floating run card by the surface and lets the overview scroll inside it with room below the last row', () => {
    expect(rule(trayCss, '.execution-detail-tray--run-card')).toMatch(/max-height:\s*100%/);
    const body = rule(panelCss, '.run-overview-body');
    expect(body).toMatch(/overflow-y:\s*auto/);
    expect(body).toMatch(/min-height:\s*0/);
    expect(body).toMatch(/padding-bottom:/);
  });

  it('centers the header contents vertically with the collapse button first, and separates the divider from the body', () => {
    expect(rule(panelCss, '.detail-tray-header--overview')).toMatch(/align-items:\s*center/);
    expect(rule(panelCss, '.detail-tray-header--overview')).toMatch(/justify-content:\s*flex-start/);
    expect(rule(panelCss, '.run-overview-body')).toMatch(/padding-top:\s*0;/);
    expect(rule(panelCss, '.run-overview-body > :first-child')).toMatch(/margin-top:\s*var\(--padding-s\)/);
  });

  it('keeps the sticky task map header flush with the top of the scroller and runs the overview column to the window edge', () => {
    expect(rule(mapCss, '.agent-run-map-header')).toMatch(/position:\s*sticky/);
    expect(rule(mapCss, '.agent-run-map-header')).toMatch(/top:\s*0;/);
    const edge = rule(
      panelCss,
      '.run-overview-body > .checklist-overview,\n.run-overview-checklist-anchor > .checklist-overview,\n.run-overview-dock > .entity-links-overview,\n.run-overview-dock > .standing-rules-overview,\n.run-overview-body > .agent-run-map',
    );
    expect(edge).toMatch(/margin-right:\s*0;/);
    expect(edge).toMatch(/border-right:\s*0;/);
    expect(edge).toMatch(/border-top-right-radius:\s*0;/);
    expect(edge).toMatch(/border-bottom-right-radius:\s*0;/);
  });

  it('docks shared work and Standing Rules at the foot of the tray, outside the one region that scrolls', () => {
    expect(rule(panelCss, '.run-overview-body')).toMatch(/overflow-y:\s*auto/);
    const dock = rule(panelCss, '.run-overview-dock');
    expect(dock).toMatch(/flex:\s*0 0 auto/);
    expect(dock).toMatch(/max-height:\s*50%/);
    expect(dock).toMatch(/overflow-y:\s*auto/);
    expect(rule(panelCss, '.run-overview-dock:empty')).toMatch(/display:\s*none/);
  });

  it('gives each docked bar the margins and padding of the pinned checklist bar, not the card spacing it also carries', () => {
    const checklistBar = rule(read('../../styles/components/detail-tray/checklist.css'), '.checklist-overview--pinned');
    const dockBar = rule(panelCss, '.run-overview-dock > .overview-dock-section');
    expect(dockBar).toMatch(/margin:\s*var\(--padding-xs\) 0 0 var\(--padding-m\);/);
    expect(checklistBar).toMatch(/margin:\s*var\(--padding-xs\) 0 0 var\(--padding-m\);/);
    expect(dockBar).toMatch(/padding:\s*0;/);
    expect(checklistBar).toMatch(/padding:\s*0;/);
    expect(rule(panelCss, '.overview-dock-section__toggle')).toMatch(/padding:\s*var\(--padding-xs\) var\(--padding-s\);/);
    expect(rule(read('../../styles/components/detail-tray/checklist.css'), '.checklist-overview__pinned-toggle')).toMatch(/padding:\s*var\(--padding-xs\) var\(--padding-s\);/);
  });

  it('does not double the vertical rhythm between overview rows', () => {
    expect(rule(trayCss, '.run-card-stages')).toMatch(/gap:\s*0;/);
  });

  it('clips the task map to its rounded border so the square sticky header and last turn do not cover the corners or let rows show behind a stuck header', () => {
    expect(rule(mapCss, '.agent-run-map')).toMatch(/border-radius:\s*var\(--corner-radius-medium\)/);
    expect(rule(mapCss, '.agent-run-map')).toMatch(/overflow:\s*clip;/);
    expect(rule(mapCss, '.agent-run-map-header')).not.toMatch(/border-radius/);
    expect(mapCss).not.toMatch(/\.agent-run-map-turn:last-child\s*\{/);
  });

  it('shows a chain with several turns in a full-height panel that keeps the ordinary left border, and leaves the floating card for a single run', () => {
    expect(rule(trayCss, '.execution-detail-tray--run-map')).toMatch(/background:\s*var\(--background-primary\)/);
    expect(rule(trayCss, '.execution-detail-tray--run-map')).not.toMatch(/border|margin-top|align-self/);
    expect(rule(trayCss, '.execution-detail-tray--run-card')).toMatch(/border:\s*0;/);
    expect(rule(trayCss, '.execution-detail-tray')).toMatch(/border-left:\s*var\(--border-thin\)\s+solid/);
  });

  it('makes the task map turn list the offset parent the turn list animation reads positions against', () => {
    expect(rule(mapCss, '.agent-run-map-turns')).toMatch(/position:\s*relative/);
  });

  it('loads the panel and shared list styles from the component entry', () => {
    expect(entryCss).toContain("./components/detail-tray/run-overview-panel.css");
    expect(entryCss).toContain('shared/disclosure/expandable-list.css');
  });
});
