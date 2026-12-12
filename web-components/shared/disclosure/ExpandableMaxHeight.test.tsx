// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ExpandableMaxHeight, { type CollapsedExtent } from './ExpandableMaxHeight';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;
let transitionDuration = '0.5s';
let frameHeight = 60;
let contentScrollHeight = 200;

function render(expanded: boolean, collapsedHeight: CollapsedExtent = 60, onOverflowChange?: (overflows: boolean) => void) {
  act(() => {
    root.render(
      <ExpandableMaxHeight expanded={expanded} collapsedHeight={collapsedHeight} contentClassName="caller-content" onOverflowChange={onOverflowChange}>
        <p>Long request text</p>
      </ExpandableMaxHeight>,
    );
  });
}

const frame = () => container.querySelector<HTMLDivElement>('.basil-expandable-max-height')!;
const content = () => container.querySelector<HTMLDivElement>('.basil-expandable-max-height__content')!;

function endHeightTransition() {
  const event = new Event('transitionend', { bubbles: true });
  Object.assign(event, { propertyName: 'height' });
  act(() => {
    frame().dispatchEvent(event);
  });
}

beforeEach(() => {
  transitionDuration = '0.5s';
  frameHeight = 60;
  contentScrollHeight = 200;
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.spyOn(window, 'getComputedStyle').mockImplementation(
    () => ({ transitionDuration, transitionDelay: '0s', fontSize: '10px' }) as unknown as CSSStyleDeclaration,
  );
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => frameHeight });
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => contentScrollHeight });
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', { configurable: true, value: () => [{}] });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ExpandableMaxHeight', () => {
  it('starts clamped to the collapsed height and keeps the caller content class', () => {
    render(false);
    expect(content().classList.contains('is-clamped')).toBe(true);
    expect(content().classList.contains('caller-content')).toBe(true);
    expect(frame().style.getPropertyValue('--basil-expandable-max-height-collapsed')).toBe('60px');
    expect(frame().style.height).toBe('');
  });

  it('gives a collapsed height in em as an em length', () => {
    render(false, { em: 9.45 });
    expect(frame().style.getPropertyValue('--basil-expandable-max-height-collapsed')).toBe('9.45em');
  });

  it('expands by lifting the clamp and transitioning the frame to the full height, then releases the height', () => {
    render(false);
    render(true);
    expect(content().classList.contains('is-clamped')).toBe(false);
    expect(frame().style.height).toBe('200px');
    endHeightTransition();
    expect(frame().style.height).toBe('');
  });

  it('collapses to the clamped height and restores the clamp only after the transition ends', () => {
    render(true);
    frameHeight = 200;
    render(false);
    expect(content().classList.contains('is-clamped')).toBe(false);
    expect(frame().style.height).toBe('60px');
    endHeightTransition();
    expect(content().classList.contains('is-clamped')).toBe(true);
    expect(frame().style.height).toBe('');
  });

  it('collapses to a height measured from the content font size for an em extent', () => {
    render(true, { em: 6 });
    frameHeight = 200;
    render(false, { em: 6 });
    expect(frame().style.height).toBe('60px');
  });

  it('reports whether collapsing hides anything', () => {
    const onOverflowChange = vi.fn();
    render(false, 60, onOverflowChange);
    expect(onOverflowChange).toHaveBeenLastCalledWith(true);
    onOverflowChange.mockClear();
    contentScrollHeight = 40;
    render(false, 61, onOverflowChange);
    expect(onOverflowChange).toHaveBeenLastCalledWith(false);
  });
});
