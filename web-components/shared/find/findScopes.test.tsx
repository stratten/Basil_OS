// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { isFindShortcut, registerFindScope, resolveFindScope } from './findScopes';

function region(html = '<input />'): HTMLElement {
  const element = document.createElement('section');
  element.innerHTML = html;
  document.body.appendChild(element);
  return element;
}

function press(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true, ...init });
  document.dispatchEvent(event);
  return event;
}

const cleanups: Array<() => void> = [];
function register(element: HTMLElement, open: () => void, priority = 0) {
  cleanups.push(registerFindScope({ containerRef: { current: element }, priority, open }));
}

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  document.body.innerHTML = '';
});

describe('isFindShortcut', () => {
  it('accepts only Command-F', () => {
    expect(isFindShortcut(new KeyboardEvent('keydown', { key: 'f', metaKey: true }))).toBe(true);
    expect(isFindShortcut(new KeyboardEvent('keydown', { key: 'F', metaKey: true }))).toBe(true);
    expect(isFindShortcut(new KeyboardEvent('keydown', { key: 'f' }))).toBe(false);
    expect(isFindShortcut(new KeyboardEvent('keydown', { key: 'f', metaKey: true, shiftKey: true }))).toBe(false);
    expect(isFindShortcut(new KeyboardEvent('keydown', { key: 'f', metaKey: true, altKey: true }))).toBe(false);
    expect(isFindShortcut(new KeyboardEvent('keydown', { key: 'g', metaKey: true }))).toBe(false);
  });
});

describe('Command-F routing', () => {
  it('opens the one registered scope and takes the key from the browser', () => {
    const open = vi.fn();
    register(region(), open);
    const event = press({ metaKey: true });
    expect(open).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves the key alone when nothing is registered, the key is not Command-F, or another handler already took it', () => {
    const open = vi.fn();
    const element = region();
    expect(press({ metaKey: true }).defaultPrevented).toBe(false);
    register(element, open);
    press({ metaKey: false });
    expect(open).not.toHaveBeenCalled();
    const taken = new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true });
    taken.preventDefault();
    document.dispatchEvent(taken);
    expect(open).not.toHaveBeenCalled();
  });

  it('opens the scope that holds the focus, and otherwise the highest priority', () => {
    const openA = vi.fn();
    const openB = vi.fn();
    const a = region('<input id="a" />');
    const b = region('<input id="b" />');
    register(a, openA, 1);
    register(b, openB, 5);
    press({ metaKey: true });
    expect(openB).toHaveBeenCalledTimes(1);
    a.querySelector('input')!.focus();
    press({ metaKey: true });
    expect(openA).toHaveBeenCalledTimes(1);
    expect(openB).toHaveBeenCalledTimes(1);
  });

  it('follows the last pointer press when the focus is on the page body', () => {
    const openA = vi.fn();
    const openB = vi.fn();
    const a = region('<p id="text">text</p>');
    const b = region('<p>other</p>');
    register(a, openA, 1);
    register(b, openB, 5);
    a.querySelector('p')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    press({ metaKey: true });
    expect(openA).toHaveBeenCalledTimes(1);
    expect(openB).not.toHaveBeenCalled();
  });

  it('skips a scope that is hidden or detached', () => {
    const openHidden = vi.fn();
    const openShown = vi.fn();
    const hidden = region();
    hidden.hidden = true;
    const detached = document.createElement('section');
    register(hidden, openHidden, 9);
    register(detached, openHidden, 9);
    register(region(), openShown, 0);
    press({ metaKey: true });
    expect(openHidden).not.toHaveBeenCalled();
    expect(openShown).toHaveBeenCalledTimes(1);
    expect(resolveFindScope()).not.toBeNull();
  });

  it('stops listening once the last scope unregisters', () => {
    const open = vi.fn();
    const unregister = registerFindScope({ containerRef: { current: region() }, priority: 0, open });
    unregister();
    expect(press({ metaKey: true }).defaultPrevented).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});
