import type { AgentRunOverviewStage } from './agentRunPresentation';

// The flash moved to shared/search so Chats can use it; re-exported so existing imports keep working.
export { flashNavigationTarget } from '@shared/search/navigationFlash';
export { scrollOffsetForElement } from '@shared/search/scrollOffset';

export type RunNavigationSection = 'activity' | 'result';

export type RunNavigationTarget =
  | { kind: 'run' }
  | { kind: 'latest' }
  | { kind: 'interaction'; entryId: string }
  | { kind: 'section'; section: RunNavigationSection };

export interface RunNavigationRequest {
  nonce: number;
  runId: string;
  target: RunNavigationTarget;
  // False skips the navigation ring on the target, for jumps (a search hit) whose destination draws its own flash.
  flash?: boolean;
}

// A turn becomes the location once its label reaches this fraction of the viewport height.
export const RUN_LOCATION_THRESHOLD_RATIO = 0.35;

export function navigationTargetForStage(stage: AgentRunOverviewStage): RunNavigationTarget {
  if (stage.kind === 'interaction' && stage.interaction) {
    return { kind: 'interaction', entryId: stage.interaction.entryId };
  }
  if (stage.kind === 'outcome') return { kind: 'section', section: 'result' };
  return { kind: 'section', section: 'activity' };
}

function attributeSelectorValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

export function findRunNavigationElement(
  container: HTMLElement,
  request: Pick<RunNavigationRequest, 'runId' | 'target'>,
  isPriorRun: boolean,
): HTMLElement | null {
  const runId = attributeSelectorValue(request.runId);
  const runAnchor = container.querySelector<HTMLElement>(`[data-run-anchor="${runId}"]`);
  const scope: ParentNode | null = isPriorRun
    ? container.querySelector(`[data-run-content="${runId}"]`)
    : container;
  const findInRun = (selector: string): HTMLElement | null => {
    if (!scope) return null;
    return Array.from(scope.querySelectorAll<HTMLElement>(selector))
      .find(element => isPriorRun || !element.closest('[data-run-content]')) ?? null;
  };
  const { target } = request;
  const targetElement = target.kind === 'interaction'
    ? findInRun(`[data-interaction-entry-id="${attributeSelectorValue(target.entryId)}"]`)
    : target.kind === 'section'
      ? findInRun(`[data-run-section="${target.section}"]`)
      : null;
  return targetElement ?? runAnchor;
}

export function computeLocationRunId(container: HTMLElement, fallbackRunId: string): string {
  const anchors = Array.from(container.querySelectorAll<HTMLElement>('[data-run-anchor]'));
  if (anchors.length === 0) return fallbackRunId;
  const threshold = container.getBoundingClientRect().top + container.clientHeight * RUN_LOCATION_THRESHOLD_RATIO;
  let locationRunId = anchors[0].dataset.runAnchor || fallbackRunId;
  for (const anchor of anchors) {
    // An earlier turn's label opens its turn block, and an off-screen turn block skips laying out its contents, so the block's own top is read. Reading the label inside it would lay that turn out again, once per turn above the reader.
    const measured = anchor.closest<HTMLElement>('.turn-block') ?? anchor;
    if (measured.getBoundingClientRect().top > threshold) break;
    locationRunId = anchor.dataset.runAnchor || locationRunId;
  }
  return locationRunId;
}

/**
 * The first turn that has any part inside the viewport, or null when the viewport is past every earlier turn, in the current turn's own content. A turn block is measured rather than its label, for the reason given in `computeLocationRunId`.
 */
export function firstVisibleRunId(container: HTMLElement): string | null {
  const viewportTop = container.getBoundingClientRect().top;
  for (const anchor of Array.from(container.querySelectorAll<HTMLElement>('[data-run-anchor]'))) {
    const measured = anchor.closest<HTMLElement>('.turn-block') ?? anchor;
    if (measured.getBoundingClientRect().bottom > viewportTop) return anchor.dataset.runAnchor || null;
  }
  return null;
}

// Collapsed earlier turns are short, so at the very top several labels can sit above the threshold at once; the top edge must still mean the first turn.
export function resolveScrollLocationRunId(container: HTMLElement, currentRunId: string, atBottom: boolean): string {
  const firstAnchor = container.querySelector<HTMLElement>('[data-run-anchor]');
  if (!firstAnchor) return currentRunId;
  const isScrollable = container.scrollHeight > container.clientHeight;
  if (isScrollable && container.scrollTop <= 1) return firstAnchor.dataset.runAnchor || currentRunId;
  if (atBottom) return currentRunId;
  return computeLocationRunId(container, currentRunId);
}

export { prefersReducedMotion } from '@shared/motion/reducedMotion';
