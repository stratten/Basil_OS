import { describe, expect, it } from 'vitest';

import {
  AGENT_TASK_COMPACT_HEIGHT,
  AGENT_TASK_COMPACT_WIDTH,
  measureCollapsedHeaderSize,
} from './collapsedHeaderSizing';

describe('measureCollapsedHeaderSize', () => {
  it('returns the fixed collapsed size when there is no header element', () => {
    expect(measureCollapsedHeaderSize(null)).toEqual({
      width: AGENT_TASK_COMPACT_WIDTH,
      height: AGENT_TASK_COMPACT_HEIGHT,
    });
  });

  // The collapsed size is intentionally fixed: header content (long titles,
  // volatile status lines) must never drive the width, since that drift was the
  // "shifting" the fixed width was introduced to remove.
  it('stays fixed regardless of header content width', () => {
    const header = { scrollWidth: 900, offsetHeight: 68 } as unknown as HTMLElement;
    expect(measureCollapsedHeaderSize(header)).toEqual({
      width: AGENT_TASK_COMPACT_WIDTH,
      height: AGENT_TASK_COMPACT_HEIGHT,
    });
  });

  // The window does not grow with the text on its own: above 100% the fixed
  // extents scale so the three stacked lines keep their 100% proportions.
  it('scales both extents above 100% text size', () => {
    expect(measureCollapsedHeaderSize(null, 1.25)).toEqual({
      width: Math.round(AGENT_TASK_COMPACT_WIDTH * 1.25),
      height: Math.round(AGENT_TASK_COMPACT_HEIGHT * 1.25),
    });
    expect(measureCollapsedHeaderSize(null, 1.4)).toEqual({ width: 420, height: 109 });
  });

  it('keeps the base size at the 90% step, which already fits', () => {
    expect(measureCollapsedHeaderSize(null, 0.9)).toEqual({
      width: AGENT_TASK_COMPACT_WIDTH,
      height: AGENT_TASK_COMPACT_HEIGHT,
    });
  });

  it('reads the page text scale when none is passed', () => {
    document.documentElement.style.setProperty('--text-scale', '1.1');
    try {
      expect(measureCollapsedHeaderSize(null)).toEqual({ width: 330, height: 86 });
    } finally {
      document.documentElement.style.removeProperty('--text-scale');
    }
  });
});
