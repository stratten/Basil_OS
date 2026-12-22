import { describe, expect, it } from 'vitest';
import { navigationReplacesPage } from './rendererReadiness';

describe('navigationReplacesPage', () => {
  it('treats a main-frame load or reload as a new page', () => {
    expect(navigationReplacesPage({ isMainFrame: true, isSameDocument: false })).toBe(true);
  });

  it('keeps the page ready while an iframe inside it loads', () => {
    expect(navigationReplacesPage({ isMainFrame: false, isSameDocument: false })).toBe(false);
  });

  it('keeps the page ready across a fragment or history navigation', () => {
    expect(navigationReplacesPage({ isMainFrame: true, isSameDocument: true })).toBe(false);
    expect(navigationReplacesPage({ isMainFrame: false, isSameDocument: true })).toBe(false);
  });
});
