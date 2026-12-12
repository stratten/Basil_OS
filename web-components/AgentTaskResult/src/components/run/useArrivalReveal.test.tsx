// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRunOverviewPresentation, AgentRunOverviewStage } from './agentRunPresentation';
import { EMPTY_RUN_ARTIFACTS, RunCard } from './RunCard';
import { useArrivalReveal } from './useArrivalReveal';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** Records, for every render, which of the watched ids the hook allowed to be shown in that render. */
function Probe({ ids, renders, watched }: { ids: string[]; renders: boolean[][]; watched: string[] }) {
  const revealed = useArrivalReveal(ids);
  renders.push(watched.map(id => revealed.has(id)));
  return null;
}

/** The probe is one component type, so rendering it again updates it, as a list updates, instead of mounting a new one. */
function renderProbe(ids: string[], renders: boolean[][], watched: string[]) {
  act(() => root.render(<Probe ids={ids} renders={renders} watched={watched} />));
}

describe('useArrivalReveal', () => {
  it('reveals every id present on the first render at once, so nothing is animated', () => {
    const renders: boolean[][] = [];
    renderProbe(['a', 'b'], renders, ['a', 'b']);
    expect(renders).toEqual([[true, true]]);
  });

  it('holds an arriving id back for the render that first sees it, then reveals it before anything is painted', () => {
    const renders: boolean[][] = [];
    renderProbe(['a'], renders, ['a', 'b']);
    renders.length = 0;
    renderProbe(['a', 'b'], renders, ['a', 'b']);
    expect(renders[0]).toEqual([true, false]);
    expect(renders[renders.length - 1]).toEqual([true, true]);
  });

  it('keeps an id revealed after it has left, so a row that returns does not animate twice', () => {
    const renders: boolean[][] = [];
    renderProbe(['a'], renders, ['b']);
    renderProbe(['a', 'b'], renders, ['b']);
    renders.length = 0;
    renderProbe(['a'], renders, ['b']);
    renderProbe(['a', 'b'], renders, ['b']);
    expect(renders.every(render => render[0])).toBe(true);
  });
});

function stage(id: string, label: string): AgentRunOverviewStage {
  return { id, kind: 'phase', label, state: 'active', startedAt: '2026-10-05T10:00:00Z', artifactCount: 0 };
}

function presentation(...stages: AgentRunOverviewStage[]): AgentRunOverviewPresentation {
  return { terminalState: 'active', activityCount: stages.length, artifactCount: 0, stages };
}

function renderCard(stages: AgentRunOverviewStage[], onSelectStage?: (stage: AgentRunOverviewStage) => void) {
  act(() => {
    root.render(
      <RunCard artifacts={EMPTY_RUN_ARTIFACTS} presentation={presentation(...stages)} isProcessing onPreviewArtifact={() => undefined} onSelectStage={onSelectStage} />,
    );
  });
}

describe('RunCard step arrival', () => {
  it.each([
    ['plain', undefined],
    ['navigable', () => undefined],
  ])('shows the steps present at first render open, with the %s row padding inside the region', (_name, onSelectStage) => {
    renderCard([stage('s1', 'Preparing request'), stage('s2', 'Completing task')], onSelectStage);
    const regions = Array.from(container.querySelectorAll<HTMLElement>('.run-card-stage-item > .basil-collapsible-region'));
    expect(regions).toHaveLength(2);
    expect(regions.every(region => !region.classList.contains('is-collapsed') && !region.hasAttribute('inert'))).toBe(true);
    expect(regions.every(region => region.querySelector('.run-card-stage') !== null)).toBe(true);
    expect(container.querySelector('li.run-card-stage')).toBeNull();
  });

  it('opens a step that arrives later inside its own region without disturbing the steps already shown', () => {
    renderCard([stage('s1', 'Preparing request')]);
    const first = container.querySelector('.run-card-stage-item .run-card-stage');
    renderCard([stage('s1', 'Preparing request'), stage('s2', 'Preparing approach')]);

    const items = container.querySelectorAll('.run-card-stage-item');
    expect(items).toHaveLength(2);
    expect(items[0].querySelector('.run-card-stage')).toBe(first);
    expect(items[1].querySelector('.basil-collapsible-region--fade')).not.toBeNull();
    expect(items[1].textContent).toContain('Preparing approach');
    expect(items[1].querySelector('.basil-collapsible-region')?.hasAttribute('inert')).toBe(false);
  });
});
