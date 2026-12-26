import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHoverIntent } from '../constellation3dHoverIntent';

function setup() {
  let hovered: string | null = null;
  let dragging = false;
  const commits: Array<string | null> = [];
  const intent = createHoverIntent({
    committed: () => hovered,
    commit: (id) => {
      hovered = id;
      commits.push(id);
    },
    isDragging: () => dragging,
  });
  return {
    intent,
    commits,
    hovered: () => hovered,
    drag: (value: boolean) => {
      dragging = value;
    },
  };
}

describe('hover intent', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('hovers an item only after the pointer has rested on it, and ends the hover after resting off it', () => {
    const { intent, hovered, commits } = setup();
    intent.observe('a');
    vi.advanceTimersByTime(50);
    expect(hovered()).toBeNull();
    vi.advanceTimersByTime(40);
    expect(hovered()).toBe('a');
    intent.observe(null);
    vi.advanceTimersByTime(70);
    expect(hovered()).toBeNull();
    expect(commits).toEqual(['a', null]);
  });

  it('does not hover an item the pointer only swept across', () => {
    const { intent, commits } = setup();
    intent.observe('a');
    vi.advanceTimersByTime(30);
    intent.observe('b');
    vi.advanceTimersByTime(30);
    intent.observe(null);
    vi.advanceTimersByTime(300);
    expect(commits).toEqual([]);
  });

  it('ends a hover that was in place when a press began, once the pointer is found over empty space afterward', () => {
    const { intent, hovered, drag } = setup();
    intent.observe('a');
    vi.advanceTimersByTime(100);
    expect(hovered()).toBe('a');
    intent.pressed();
    drag(true);
    drag(false);
    intent.observe(null);
    vi.advanceTimersByTime(70);
    expect(hovered()).toBeNull();
  });

  it('moves a hover that was in place when a press began to the next item the pointer is found on', () => {
    const { intent, hovered, drag } = setup();
    intent.observe('a');
    vi.advanceTimersByTime(100);
    intent.pressed();
    drag(true);
    drag(false);
    intent.observe('b');
    vi.advanceTimersByTime(90);
    expect(hovered()).toBe('b');
  });

  it('keeps the hover when the pointer is still on the same item after a press', () => {
    const { intent, hovered, commits } = setup();
    intent.observe('a');
    vi.advanceTimersByTime(100);
    intent.pressed();
    intent.observe('a');
    vi.advanceTimersByTime(300);
    expect(hovered()).toBe('a');
    expect(commits).toEqual(['a']);
  });

  it('drops a change that is still waiting when a press begins, and applies no change while dragging', () => {
    const { intent, hovered, commits, drag } = setup();
    intent.observe('a');
    intent.pressed();
    vi.advanceTimersByTime(300);
    expect(commits).toEqual([]);
    drag(true);
    intent.observe('b');
    vi.advanceTimersByTime(300);
    expect(hovered()).toBeNull();
  });

  it('ends the hover at once when the pointer leaves the view', () => {
    const { intent, hovered } = setup();
    intent.observe('a');
    vi.advanceTimersByTime(100);
    intent.left();
    expect(hovered()).toBeNull();
    intent.observe('a');
    vi.advanceTimersByTime(100);
    expect(hovered()).toBe('a');
  });
});
