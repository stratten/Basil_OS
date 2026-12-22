import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WindowManager } from '../windows/windowManager';

const cursor = vi.hoisted(() => ({ point: { x: 0, y: 0 } }));
vi.mock('electron', () => ({ screen: { getCursorScreenPoint: () => cursor.point } }));

import { AGENT_TASK_POINTER_EVENT, installAgentTaskHeaderPointer, pointerInWindowContent } from './agentTaskHeaderPointer';

const bounds = { x: 100, y: 200, width: 400, height: 300 };

describe('pointerInWindowContent', () => {
  it('reports the pointer relative to the window content', () => {
    expect(pointerInWindowContent(bounds, { x: 150, y: 230 })).toEqual({ x: 50, y: 30 });
  });

  it('counts the top-left corner as inside and the right and bottom edges as outside', () => {
    expect(pointerInWindowContent(bounds, { x: 100, y: 200 })).toEqual({ x: 0, y: 0 });
    expect(pointerInWindowContent(bounds, { x: 500, y: 250 })).toBeNull();
    expect(pointerInWindowContent(bounds, { x: 250, y: 500 })).toBeNull();
  });

  it('reports null outside the window', () => {
    expect(pointerInWindowContent(bounds, { x: 99, y: 250 })).toBeNull();
    expect(pointerInWindowContent(bounds, { x: 250, y: 199 })).toBeNull();
  });

  it('converts to page pixels when the window is zoomed', () => {
    expect(pointerInWindowContent(bounds, { x: 200, y: 260 }, 2)).toEqual({ x: 50, y: 30 });
  });

  it('falls back to no zoom for a zero or negative factor', () => {
    expect(pointerInWindowContent(bounds, { x: 150, y: 230 }, 0)).toEqual({ x: 50, y: 30 });
  });
});

describe('installAgentTaskHeaderPointer', () => {
  type FakeContents = { isDestroyed: () => boolean; getZoomFactor: () => number; executeJavaScript: ReturnType<typeof vi.fn>; destroyed: boolean };
  const newContents = (): FakeContents => {
    const contents: FakeContents = {
      destroyed: false,
      isDestroyed: () => contents.destroyed,
      getZoomFactor: () => 1,
      executeJavaScript: vi.fn(() => Promise.resolve()),
    };
    return contents;
  };

  function install(pages: Record<string, { kind: string; contents: FakeContents; bounds: { x: number; y: number; width: number; height: number } | null }>) {
    let loaded: (windowId: string) => void = () => {};
    const manager = {
      onPageLoaded: (listener: (windowId: string) => void) => {
        loaded = listener;
        return () => {};
      },
      getWindowKind: (id: string) => pages[id]?.kind,
      webContentsFor: (id: string) => pages[id]?.contents ?? null,
      contentScreenBoundsFor: (id: string) => pages[id]?.bounds ?? null,
    };
    installAgentTaskHeaderPointer(manager as unknown as WindowManager);
    return (id: string) => loaded(id);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    cursor.point = { x: 0, y: 0 };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tells a task page embedded in the Board where the pointer is, in the page\'s own coordinates', () => {
    const contents = newContents();
    const pageLoaded = install({ 'agentTaskResult@basilBoard': { kind: 'agentTaskResult', contents, bounds: { x: 300, y: 80, width: 500, height: 600 } } });
    pageLoaded('agentTaskResult@basilBoard');
    cursor.point = { x: 340, y: 100 };
    vi.advanceTimersByTime(60);
    expect(contents.executeJavaScript).toHaveBeenCalledTimes(1);
    const script = String(contents.executeJavaScript.mock.calls[0][0]);
    expect(script).toContain(AGENT_TASK_POINTER_EVENT);
    expect(script).toContain('detail: {"x":40,"y":20}');
  });

  it('also tracks a detached task window and ignores unrelated windows', () => {
    const detached = newContents();
    const other = newContents();
    const pageLoaded = install({
      detached: { kind: 'detachedAgentTaskResult', contents: detached, bounds: { x: 0, y: 0, width: 400, height: 300 } },
      settings: { kind: 'settings', contents: other, bounds: { x: 0, y: 0, width: 400, height: 300 } },
    });
    pageLoaded('detached');
    pageLoaded('settings');
    cursor.point = { x: 10, y: 10 };
    vi.advanceTimersByTime(60);
    expect(detached.executeJavaScript).toHaveBeenCalledTimes(1);
    expect(other.executeJavaScript).not.toHaveBeenCalled();
  });

  it('sends only changes, and one null when the pointer leaves the page', () => {
    const contents = newContents();
    const pageLoaded = install({ task: { kind: 'agentTaskResult', contents, bounds: { x: 0, y: 0, width: 400, height: 300 } } });
    pageLoaded('task');
    cursor.point = { x: 10, y: 10 };
    vi.advanceTimersByTime(200);
    expect(contents.executeJavaScript).toHaveBeenCalledTimes(1);
    cursor.point = { x: 900, y: 900 };
    vi.advanceTimersByTime(200);
    expect(contents.executeJavaScript).toHaveBeenCalledTimes(2);
    expect(String(contents.executeJavaScript.mock.calls[1][0])).toContain('detail: null');
  });

  it('reports nothing while the page is hidden', () => {
    const contents = newContents();
    const pageLoaded = install({ task: { kind: 'agentTaskResult', contents, bounds: null } });
    pageLoaded('task');
    cursor.point = { x: 10, y: 10 };
    vi.advanceTimersByTime(200);
    expect(contents.executeJavaScript).not.toHaveBeenCalled();
  });

  it('picks up a page that is closed and opened again under the same id', () => {
    const first = newContents();
    const pages = { 'agentTaskResult@basilBoard': { kind: 'agentTaskResult', contents: first, bounds: { x: 0, y: 0, width: 400, height: 300 } } };
    const pageLoaded = install(pages);
    pageLoaded('agentTaskResult@basilBoard');
    first.destroyed = true;
    const second = newContents();
    pages['agentTaskResult@basilBoard'] = { kind: 'agentTaskResult', contents: second, bounds: { x: 0, y: 0, width: 400, height: 300 } };
    pageLoaded('agentTaskResult@basilBoard');
    cursor.point = { x: 10, y: 10 };
    vi.advanceTimersByTime(200);
    expect(second.executeJavaScript).toHaveBeenCalledTimes(1);
    expect(first.executeJavaScript).not.toHaveBeenCalled();
  });
});
