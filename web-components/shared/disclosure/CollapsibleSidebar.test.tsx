// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import CollapsibleSidebar from './CollapsibleSidebar';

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

function renderSidebar(expanded: boolean) {
  act(() => {
    root.render(
      <CollapsibleSidebar expanded={expanded} className="test-sidebar" ariaLabel="Test history" collapsedContent={<button type="button">Show</button>}>
        <button type="button">Hide</button>
      </CollapsibleSidebar>,
    );
  });
  return container.querySelector<HTMLElement>('aside.basil-collapsible-sidebar')!;
}

describe('CollapsibleSidebar', () => {
  it('marks the expanded layer active and the collapsed layer inert', () => {
    const sidebar = renderSidebar(true);
    expect(sidebar.className).toBe('basil-collapsible-sidebar is-expanded test-sidebar');
    expect(sidebar.getAttribute('aria-label')).toBe('Test history');
    const collapsedLayer = sidebar.querySelector('.basil-collapsible-sidebar__layer--collapsed')!;
    const expandedLayer = sidebar.querySelector('.basil-collapsible-sidebar__layer--expanded')!;
    expect(collapsedLayer.hasAttribute('inert')).toBe(true);
    expect(collapsedLayer.getAttribute('aria-hidden')).toBe('true');
    expect(expandedLayer.hasAttribute('inert')).toBe(false);
    expect(expandedLayer.getAttribute('aria-hidden')).toBe('false');
  });

  it('keeps the same element and both layers mounted when collapsing', () => {
    const expanded = renderSidebar(true);
    const hideButton = expanded.querySelector('.basil-collapsible-sidebar__layer--expanded button');
    const collapsed = renderSidebar(false);
    expect(collapsed).toBe(expanded);
    expect(collapsed.className).toBe('basil-collapsible-sidebar is-collapsed test-sidebar');
    expect(collapsed.querySelector('.basil-collapsible-sidebar__layer--expanded button')).toBe(hideButton);
    expect(collapsed.querySelector('.basil-collapsible-sidebar__layer--expanded')!.hasAttribute('inert')).toBe(true);
    expect(collapsed.querySelector('.basil-collapsible-sidebar__layer--collapsed')!.hasAttribute('inert')).toBe(false);
  });

  it('renders a div root without an accessible name when requested', () => {
    act(() => {
      root.render(<CollapsibleSidebar element="div" expanded collapsedContent={null}>content</CollapsibleSidebar>);
    });
    expect(container.firstElementChild?.tagName).toBe('DIV');
    expect(container.firstElementChild?.hasAttribute('aria-label')).toBe(false);
  });

  it('marks an end-edge sidebar so its layers anchor to the right', () => {
    act(() => {
      root.render(
        <CollapsibleSidebar expanded={false} side="end" className="test-sidebar" collapsedContent={<button type="button">Show</button>}>
          <button type="button">Hide</button>
        </CollapsibleSidebar>,
      );
    });
    const sidebar = container.querySelector<HTMLElement>('aside.basil-collapsible-sidebar')!;
    expect(sidebar.className).toBe('basil-collapsible-sidebar basil-collapsible-sidebar--end is-collapsed test-sidebar');
  });

  it('supports keyboard and double-click resizing for start and end sidebars when resizable is configured', () => {
    window.localStorage.removeItem('test.sidebar.start');
    act(() => {
      root.render(
        <CollapsibleSidebar
          expanded
          side="start"
          ariaLabel="History"
          resizable={{ defaultWidth: 220, minWidth: 170, maxWidth: 400, storageKey: 'test.sidebar.start' }}
          collapsedContent={<button type="button">Show</button>}
        >
          <button type="button">Hide</button>
        </CollapsibleSidebar>,
      );
    });
    const sidebar = container.querySelector<HTMLElement>('aside.basil-collapsible-sidebar')!;
    const handle = container.querySelector<HTMLDivElement>('[role="separator"]')!;
    expect(sidebar.style.getPropertyValue('--basil-sidebar-expanded-width')).toBe('220px');
    expect(handle.getAttribute('aria-valuenow')).toBe('220');

    act(() => {
      handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(sidebar.style.getPropertyValue('--basil-sidebar-expanded-width')).toBe('244px');
    expect(window.localStorage.getItem('test.sidebar.start')).toBe('244');

    act(() => {
      handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(sidebar.style.getPropertyValue('--basil-sidebar-expanded-width')).toBe('220px');
    expect(window.localStorage.getItem('test.sidebar.start')).toBeNull();

    // Collapsing hides the resize handle.
    act(() => {
      root.render(
        <CollapsibleSidebar
          expanded={false}
          side="start"
          ariaLabel="History"
          resizable={{ defaultWidth: 220, minWidth: 170, maxWidth: 400, storageKey: 'test.sidebar.start' }}
          collapsedContent={<button type="button">Show</button>}
        >
          <button type="button">Hide</button>
        </CollapsibleSidebar>,
      );
    });
    expect(container.querySelector('[role="separator"]')).toBeNull();
  });
});
