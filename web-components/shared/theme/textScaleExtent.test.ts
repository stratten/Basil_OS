import { afterEach, describe, expect, it, vi } from 'vitest';

import { markHostThemeApplied } from './hostThemeSignal';
import { readTextScale, scaleWindowExtent, subscribeTextScale, windowScaleFor } from './textScaleExtent';

function setScale(value: string | null) {
  if (value === null) document.documentElement.style.removeProperty('--text-scale');
  else document.documentElement.style.setProperty('--text-scale', value);
}

afterEach(() => setScale(null));

describe('readTextScale', () => {
  it('is 1 when the host has not published a scale', () => {
    expect(readTextScale()).toBe(1);
  });

  it('reads the published scale', () => {
    setScale('1.25');
    expect(readTextScale()).toBe(1.25);
  });

  it('falls back to 1 for a value that is not a number', () => {
    setScale('large');
    expect(readTextScale()).toBe(1);
  });

  it('clamps a published value to the offered range', () => {
    setScale('3');
    expect(readTextScale()).toBe(1.4);
  });
});

describe('windowScaleFor', () => {
  it('never shrinks below the 100% size', () => {
    expect(windowScaleFor(0.9)).toBe(1);
    expect(windowScaleFor(1)).toBe(1);
  });

  it('grows with the text size', () => {
    expect(windowScaleFor(1.1)).toBe(1.1);
    expect(windowScaleFor(1.4)).toBe(1.4);
  });

  it('treats a non-finite scale as 100%', () => {
    expect(windowScaleFor(Number.NaN)).toBe(1);
  });
});

describe('scaleWindowExtent', () => {
  it('keeps the base size at 90% and 100%', () => {
    expect(scaleWindowExtent(78, 0.9)).toBe(78);
    expect(scaleWindowExtent(78, 1)).toBe(78);
  });

  it('scales and rounds to a whole point above 100%', () => {
    expect(scaleWindowExtent(78, 1.25)).toBe(98);
    expect(scaleWindowExtent(300, 1.4)).toBe(420);
    expect(scaleWindowExtent(340, 1.1)).toBe(374);
  });

  it('reads the page scale when none is given', () => {
    setScale('1.4');
    expect(scaleWindowExtent(100)).toBe(140);
  });
});

describe('subscribeTextScale', () => {
  it('notifies when the host theme is applied and stops after unsubscribe', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeTextScale(listener);
    markHostThemeApplied();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    markHostThemeApplied();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
