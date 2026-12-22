// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConstellationSvgCanvas from '../ConstellationSvgCanvas';
import { buildConstellationScene } from '../constellationScene';
import type { GraphViewResult } from '../../pensieveApi';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const RECT = { left: 10, top: 20, width: 900, height: 600 };

function sampleResult(): GraphViewResult {
  return {
    spec: { title: 'Zoom', layout: 'force_2d', entity_types: ['agent_task'], group_by_mode: 'work_state', include_edges: true } as GraphViewResult['spec'],
    nodes: [
      {
        id: 'task-1',
        entity_type: 'agent_task',
        display_name: 'Task one',
        source_record_id: 'root-1',
        summary: '',
        work_state: 'in_progress',
        waiting_on_user: false,
        owner_session_id: 'root-1',
        priority_num: null,
        severity_num: null,
        effort_num: null,
        due_at: null,
        degree: 0,
        attributes: {},
        group_keys: ['in_progress'],
        links: [],
      },
    ],
    edges: [],
    groups: [],
    stats: { node_count: 1, total_matching_count: 1, edge_count: 0, waiting_on_user_count: 0, group_count: 0 },
    coverage_warnings: [],
  };
}

function parseViewBox(svg: SVGSVGElement): { x: number; y: number; width: number; height: number } {
  const [x, y, width, height] = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number);
  return { x, y, width, height };
}

/** The map point under a client position, for an SVG that fits its view box in the element with "xMidYMid meet". */
function pointUnder(svg: SVGSVGElement, clientX: number, clientY: number) {
  const box = parseViewBox(svg);
  const scale = Math.min(RECT.width / box.width, RECT.height / box.height);
  const offsetX = (RECT.width - box.width * scale) / 2;
  const offsetY = (RECT.height - box.height * scale) / 2;
  return { x: box.x + (clientX - RECT.left - offsetX) / scale, y: box.y + (clientY - RECT.top - offsetY) / scale };
}

describe('ConstellationSvgCanvas zoom', () => {
  let host: HTMLDivElement;
  let root: Root;
  let svg: SVGSVGElement;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      () => ({ ...RECT, right: RECT.left + RECT.width, bottom: RECT.top + RECT.height, x: RECT.left, y: RECT.top, toJSON: () => ({}) }) as DOMRect,
    );
    act(() => {
      root.render(
        <ConstellationSvgCanvas
          scene={buildConstellationScene(sampleResult(), { mode: 'clusters' })}
          selectedNodeId={null}
          connectSourceId={null}
          onSelectNode={() => undefined}
          onFocusNode={() => undefined}
          onConnectTarget={() => undefined}
        />,
      );
    });
    svg = host.querySelector('svg.constellation-svg') as SVGSVGElement;
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  const wheel = (deltaY: number, clientX: number, clientY: number, ctrlKey = false) => {
    act(() => {
      svg.dispatchEvent(new WheelEvent('wheel', { deltaY, clientX, clientY, ctrlKey, bubbles: true, cancelable: true }));
    });
  };

  it('zooms in on the point under the pointer, leaving that map point exactly where it was on screen', () => {
    const before = pointUnder(svg, 700, 150);
    const sizeBefore = parseViewBox(svg).width;
    wheel(-100, 700, 150);
    expect(parseViewBox(svg).width).toBeLessThan(sizeBefore);
    const after = pointUnder(svg, 700, 150);
    expect(after.x).toBeCloseTo(before.x, 0);
    expect(after.y).toBeCloseTo(before.y, 0);
  });

  it('keeps the point fixed across several wheel events and a zoom back out', () => {
    const before = pointUnder(svg, 200, 500);
    wheel(-100, 200, 500);
    wheel(-100, 200, 500);
    wheel(-100, 200, 500);
    wheel(100, 200, 500);
    const after = pointUnder(svg, 200, 500);
    expect(after.x).toBeCloseTo(before.x, 0);
    expect(after.y).toBeCloseTo(before.y, 0);
  });

  it('zooms from a trackpad pinch, which arrives as a wheel event with the control key held', () => {
    const sizeBefore = parseViewBox(svg).width;
    wheel(-6, 460, 320, true);
    expect(parseViewBox(svg).width).toBeLessThan(sizeBefore);
  });

  it('zooms from a Safari pinch gesture around the fingers, and ends it cleanly', () => {
    const before = pointUnder(svg, 640, 400);
    const sizeBefore = parseViewBox(svg).width;
    const gesture = (type: string, scale: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true }) as Event & { scale: number; clientX: number; clientY: number };
      Object.assign(event, { scale, clientX: 640, clientY: 400 });
      act(() => {
        svg.dispatchEvent(event);
      });
    };
    gesture('gesturestart', 1);
    gesture('gesturechange', 1.5);
    gesture('gesturechange', 2);
    gesture('gestureend', 2);
    expect(parseViewBox(svg).width).toBeCloseTo(sizeBefore / 2, 0);
    const after = pointUnder(svg, 640, 400);
    expect(after.x).toBeCloseTo(before.x, 0);
    expect(after.y).toBeCloseTo(before.y, 0);
  });

  it('stops the page from handling the wheel itself', () => {
    const event = new WheelEvent('wheel', { deltaY: -100, clientX: 300, clientY: 300, bubbles: true, cancelable: true });
    act(() => {
      svg.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
  });
});
