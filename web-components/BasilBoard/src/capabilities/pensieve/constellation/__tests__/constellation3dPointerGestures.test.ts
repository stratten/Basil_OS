import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLICK_TRAVEL_LIMIT_PX,
  DOUBLE_CLICK_WINDOW_MS,
  createContextMenuGate,
  createDeferredSelect,
} from '../constellation3dPointerGestures';

const point = { clientX: 40, clientY: 50 };

describe('context menu gate', () => {
  it('waits for the release before opening, and suppresses the native menu', () => {
    const open = vi.fn();
    const gate = createContextMenuGate<{ id: string }>(open);
    gate.pressStarted();
    expect(gate.contextMenuRequested({ id: 'a' }, point, 0)).toBe(true);
    expect(open).not.toHaveBeenCalled();
    gate.released(point, 2);
    expect(open).toHaveBeenCalledWith({ id: 'a' }, point);
  });

  it('does not open after a right-drag that traveled past the click limit', () => {
    const open = vi.fn();
    const gate = createContextMenuGate<{ id: string }>(open);
    gate.pressStarted();
    gate.contextMenuRequested({ id: 'a' }, point, 0);
    gate.released(point, CLICK_TRAVEL_LIMIT_PX + 1);
    expect(open).not.toHaveBeenCalled();
  });

  it('does not open when the gesture is canceled', () => {
    const open = vi.fn();
    const gate = createContextMenuGate<{ id: string }>(open);
    gate.pressStarted();
    gate.contextMenuRequested({ id: 'a' }, point, 0);
    gate.released(point, Number.POSITIVE_INFINITY);
    expect(open).not.toHaveBeenCalled();
  });

  it('leaves the native menu alone when no orb is under the pointer', () => {
    const open = vi.fn();
    const gate = createContextMenuGate<{ id: string }>(open);
    gate.pressStarted();
    expect(gate.contextMenuRequested(null, point, 0)).toBe(false);
    gate.released(point, 0);
    expect(open).not.toHaveBeenCalled();
  });

  it('opens at once when the platform reports the menu after the release', () => {
    const open = vi.fn();
    const gate = createContextMenuGate<{ id: string }>(open);
    gate.pressStarted();
    gate.released(point, 0);
    expect(gate.contextMenuRequested({ id: 'a' }, point, 1)).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(gate.contextMenuRequested({ id: 'a' }, point, CLICK_TRAVEL_LIMIT_PX + 1)).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('opens only once per press', () => {
    const open = vi.fn();
    const gate = createContextMenuGate<{ id: string }>(open);
    gate.pressStarted();
    gate.contextMenuRequested({ id: 'a' }, point, 0);
    gate.released(point, 0);
    gate.released(point, 0);
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('deferred select', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('selects after the double-click window when no second click arrives', () => {
    const select = vi.fn();
    const deferred = createDeferredSelect(select);
    deferred.clicked({ id: 'a' });
    vi.advanceTimersByTime(DOUBLE_CLICK_WINDOW_MS - 1);
    expect(select).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(select).toHaveBeenCalledWith({ id: 'a' });
  });

  it('never selects when a fast double-click lands on the same orb', () => {
    const select = vi.fn();
    const deferred = createDeferredSelect(select);
    deferred.clicked({ id: 'a' });
    deferred.clicked({ id: 'a' });
    deferred.doubleClicked();
    vi.advanceTimersByTime(DOUBLE_CLICK_WINDOW_MS * 2);
    expect(select).not.toHaveBeenCalled();
  });

  it('selects the first orb at once when a different orb is clicked, then the second after the window', () => {
    const select = vi.fn();
    const deferred = createDeferredSelect(select);
    deferred.clicked({ id: 'a' });
    deferred.clicked({ id: 'b' });
    expect(select).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenLastCalledWith({ id: 'a' });
    vi.advanceTimersByTime(DOUBLE_CLICK_WINDOW_MS);
    expect(select).toHaveBeenLastCalledWith({ id: 'b' });
  });

  it('selects the pending orb when empty space is clicked', () => {
    const select = vi.fn();
    const deferred = createDeferredSelect(select);
    deferred.clicked({ id: 'a' });
    deferred.clicked(null);
    expect(select).toHaveBeenCalledWith({ id: 'a' });
    vi.advanceTimersByTime(DOUBLE_CLICK_WINDOW_MS * 2);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it('drops a pending select on cancel', () => {
    const select = vi.fn();
    const deferred = createDeferredSelect(select);
    deferred.clicked({ id: 'a' });
    deferred.cancel();
    vi.advanceTimersByTime(DOUBLE_CLICK_WINDOW_MS * 2);
    expect(select).not.toHaveBeenCalled();
  });
});
