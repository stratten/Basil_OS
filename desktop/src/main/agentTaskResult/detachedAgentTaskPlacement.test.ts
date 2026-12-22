import { describe, expect, it } from 'vitest';
import { DETACHED_AGENT_TASK_WINDOW_SIZE, detachedAgentTaskWindowFrame } from './detachedAgentTaskPlacement';

const visible = { x: 0, y: 25, width: 1440, height: 875 };

describe('detachedAgentTaskWindowFrame', () => {
  it('places the first window to the right of the source, top edges aligned', () => {
    const source = { x: 100, y: 100, width: 500, height: 600 };
    expect(detachedAgentTaskWindowFrame(DETACHED_AGENT_TASK_WINDOW_SIZE, source, visible, [])).toEqual({
      x: 624,
      y: 100,
      width: 560,
      height: 400,
    });
  });

  it('falls back to the left side when the right side is occupied', () => {
    const source = { x: 700, y: 100, width: 300, height: 600 };
    const occupied = [{ x: 1024, y: 100, width: 416, height: 400 }];
    const frame = detachedAgentTaskWindowFrame(DETACHED_AGENT_TASK_WINDOW_SIZE, source, visible, occupied);
    expect(frame).toEqual({ x: 116, y: 100, width: 560, height: 400 });
  });

  it('clamps inside the visible frame and shrinks to fit a small screen', () => {
    const small = { x: 0, y: 0, width: 500, height: 300 };
    const frame = detachedAgentTaskWindowFrame(DETACHED_AGENT_TASK_WINDOW_SIZE, { x: 0, y: 0, width: 100, height: 100 }, small, []);
    expect(frame).toEqual({ x: 0, y: 0, width: 500, height: 300 });
  });

  it('cascades when every base position overlaps, choosing the least overlap', () => {
    const source = { x: 400, y: 200, width: 400, height: 400 };
    const occupied = [
      { x: 824, y: 200, width: 560, height: 400 },
      { x: -184, y: 200, width: 560, height: 400 },
    ];
    const frame = detachedAgentTaskWindowFrame(DETACHED_AGENT_TASK_WINDOW_SIZE, source, visible, occupied);
    expect(frame.width).toBe(560);
    expect(frame.x).toBeGreaterThanOrEqual(0);
    expect(frame.y + frame.height).toBeLessThanOrEqual(visible.y + visible.height);
  });
});
