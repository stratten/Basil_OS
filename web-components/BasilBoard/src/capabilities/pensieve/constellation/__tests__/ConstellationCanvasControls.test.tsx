import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MIN_DETAIL_LEVEL } from '../constellationDetailLevels';
import {
  ConstellationDetailControls,
  ConstellationLinksToggle,
  type ConstellationDetailControl,
} from '../ConstellationCanvasControls';
import ConstellationView from '../ConstellationView';
import type { GraphViewNode, GraphViewResult } from '../../pensieveApi';

afterEach(cleanup);

function detailControl(overrides: Partial<ConstellationDetailControl> = {}): ConstellationDetailControl {
  return { level: 1, minLevel: MIN_DETAIL_LEVEL, maxLevel: 4, moreResultsAvailable: false, loading: false, onChange: vi.fn(), ...overrides };
}

describe('ConstellationDetailControls', () => {
  it('steps the level down and up, and shows how many items are drawn out of how many are loaded', () => {
    const detail = detailControl();
    render(<ConstellationDetailControls detail={detail} drawnCount={72} candidateCount={110} />);
    expect(screen.getByText('72 of 110')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(detail.onChange).toHaveBeenLastCalledWith(0);
    cleanup();
    const atDefault = detailControl({ level: 0 });
    render(<ConstellationDetailControls detail={atDefault} drawnCount={72} candidateCount={110} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(atDefault.onChange).toHaveBeenLastCalledWith(-1);
    cleanup();
    render(<ConstellationDetailControls detail={detail} drawnCount={72} candidateCount={110} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(detail.onChange).toHaveBeenLastCalledWith(2);
  });

  it('turns Show less off at the lowest level and Show more off when nothing more can be drawn', () => {
    const lowest = detailControl({ level: MIN_DETAIL_LEVEL });
    const { unmount } = render(<ConstellationDetailControls detail={lowest} drawnCount={30} candidateCount={30} />);
    expect((screen.getByRole('button', { name: 'Show less' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Show more' }) as HTMLButtonElement).disabled).toBe(true);
    unmount();

    render(<ConstellationDetailControls detail={detailControl({ level: 4 })} drawnCount={30} candidateCount={90} />);
    expect((screen.getByRole('button', { name: 'Show more' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps Show more on while loaded items are still undrawn or more results can be loaded', () => {
    const { unmount } = render(<ConstellationDetailControls detail={detailControl({ level: 0 })} drawnCount={30} candidateCount={90} />);
    expect((screen.getByRole('button', { name: 'Show more' }) as HTMLButtonElement).disabled).toBe(false);
    unmount();

    render(<ConstellationDetailControls detail={detailControl({ level: 0, moreResultsAvailable: true })} drawnCount={90} candidateCount={90} />);
    expect((screen.getByRole('button', { name: 'Show more' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText('90 of 90+')).toBeTruthy();
  });

  it('shows a loading state, and warns about a large map only at the high levels', () => {
    const { unmount } = render(<ConstellationDetailControls detail={detailControl({ level: 2 })} drawnCount={100} candidateCount={200} />);
    expect(screen.queryByText('Large map')).toBeNull();
    unmount();

    render(<ConstellationDetailControls detail={detailControl({ level: 3, loading: true })} drawnCount={200} candidateCount={400} />);
    expect(screen.getByText('Large map')).toBeTruthy();
    const loading = screen.getByRole('button', { name: 'Loading...' }) as HTMLButtonElement;
    expect(loading.disabled).toBe(true);
  });
});

describe('ConstellationLinksToggle', () => {
  it('reports its pressed state and flips it on click', () => {
    const onChange = vi.fn();
    render(<ConstellationLinksToggle showLinks onShowLinksChange={onChange} />);
    const toggle = screen.getByRole('button', { name: 'Links' });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(false);
  });
});

function task(id: string, links: GraphViewNode['links'] = []): GraphViewNode {
  return {
    id,
    entity_type: 'agent_task',
    display_name: id,
    source_record_id: `${id}-root`,
    summary: '',
    work_state: 'in_progress',
    waiting_on_user: false,
    owner_session_id: `${id}-root`,
    priority_num: null,
    severity_num: null,
    effort_num: null,
    due_at: null,
    degree: 1,
    attributes: {},
    group_keys: [],
    links,
  };
}

describe('ConstellationView map controls', () => {
  const result = {
    spec: { title: 'Tasks', layout: 'constellation_3d', entity_types: ['agent_task'], group_by_mode: 'work_state', include_edges: true },
    nodes: [task('task-a'), task('task-b')],
    edges: [{ id: 'edge-ab', from_entity_id: 'task-a', to_entity_id: 'task-b', edge_type: 'relates_to', state: 'active', reason: '' }],
    groups: [],
    stats: { node_count: 2, edge_count: 1, waiting_on_user_count: 0, group_count: 1 },
    coverage_warnings: [],
  } as unknown as GraphViewResult;

  it('hides and shows the lines between items from the Links toggle, and keeps the items', () => {
    const { container } = render(<ConstellationView result={result} navigation={{}} onGraphChanged={vi.fn()} />);
    expect(container.querySelectorAll('.constellation-edge').length).toBe(1);
    const nodeCount = container.querySelectorAll('.constellation-node').length;
    fireEvent.click(screen.getByRole('button', { name: 'Links' }));
    expect(container.querySelectorAll('.constellation-edge').length).toBe(0);
    expect(container.querySelectorAll('.constellation-node').length).toBe(nodeCount);
    expect(screen.getByRole('button', { name: 'Links' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Links' }));
    expect(container.querySelectorAll('.constellation-edge').length).toBe(1);
  });

  it('offers Show less and Show more beside the zoom buttons once a detail control is supplied', () => {
    const onChange = vi.fn();
    render(
      <ConstellationView
        result={result}
        navigation={{}}
        onGraphChanged={vi.fn()}
        detail={{ level: 0, minLevel: MIN_DETAIL_LEVEL, maxLevel: 4, moreResultsAvailable: true, loading: false, onChange }}
      />,
    );
    const group = screen.getByRole('group', { name: 'Map zoom controls' });
    const labels = Array.from(group.querySelectorAll('button')).map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim());
    expect(labels).toEqual(['G: 1.00', 'Show less', 'Show more', 'Zoom out', 'Zoom in', 'Links', 'View all', 'Reset']);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(onChange).toHaveBeenCalledWith(1);
  });
});

describe('ConstellationView narrowing and fitting', () => {
  const many = {
    spec: { title: 'Tasks', layout: 'constellation_3d', entity_types: ['agent_task'], group_by_mode: 'work_state', include_edges: true },
    nodes: Array.from({ length: 30 }, (_unused, index) => task(`task-${String(index).padStart(2, '0')}`)),
    edges: [],
    groups: [],
    stats: { node_count: 30, edge_count: 0, waiting_on_user_count: 0, group_count: 1 },
    coverage_warnings: [],
  } as unknown as GraphViewResult;

  const positions = (container: HTMLElement) => new Map(
    Array.from(container.querySelectorAll('[data-constellation-node="true"]')).map((node) => [node.getAttribute('aria-label') ?? '', node.getAttribute('transform') ?? ''] as const),
  );

  it('keeps every item that stays visible close to where it was when the map is narrowed, instead of laying the map out afresh', () => {
    const detail = (level: number) => ({ level, minLevel: MIN_DETAIL_LEVEL, maxLevel: 4, moreResultsAvailable: false, loading: false, onChange: vi.fn() });
    const { container, rerender } = render(<ConstellationView result={many} navigation={{}} onGraphChanged={vi.fn()} detail={detail(0)} layoutEpoch="e1" />);
    const wide = positions(container);
    rerender(<ConstellationView result={many} navigation={{}} onGraphChanged={vi.fn()} detail={detail(-3)} layoutEpoch="e1" />);
    const narrow = positions(container);
    expect(narrow.size).toBeGreaterThan(0);
    expect(narrow.size).toBeLessThan(wide.size);
    const point = (transform: string | undefined) => {
      const match = /translate\(([-\d.]+), ([-\d.]+)\)/.exec(transform ?? '');
      return { x: Number(match?.[1]), y: Number(match?.[2]) };
    };
    for (const [label, transform] of narrow) {
      const before = point(wide.get(label));
      const after = point(transform);
      expect(Number.isFinite(before.x)).toBe(true);
      expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThan(60);
    }
  });

  it('fits every drawn item in the pane from View all', () => {
    const { container } = render(<ConstellationView result={many} navigation={{}} onGraphChanged={vi.fn()} />);
    const svg = container.querySelector('svg.constellation-svg') as SVGSVGElement;
    const before = svg.getAttribute('viewBox');
    fireEvent.click(screen.getByRole('button', { name: 'View all' }));
    const after = svg.getAttribute('viewBox') as string;
    expect(after).not.toBe(before);
    const [x, y, width, height] = after.split(' ').map(Number);
    for (const node of Array.from(container.querySelectorAll('[data-constellation-node="true"]'))) {
      const match = /translate\(([-\d.]+), ([-\d.]+)\)/.exec(node.getAttribute('transform') ?? '');
      expect(match).not.toBeNull();
      const nodeX = Number(match?.[1]);
      const nodeY = Number(match?.[2]);
      expect(nodeX).toBeGreaterThanOrEqual(x);
      expect(nodeX).toBeLessThanOrEqual(x + width);
      expect(nodeY).toBeGreaterThanOrEqual(y);
      expect(nodeY).toBeLessThanOrEqual(y + height);
    }
  });
});

describe('ConstellationView gravity control', () => {
  const sparse = {
    spec: { title: 'Tasks', layout: 'constellation_3d', entity_types: ['agent_task'], group_by_mode: 'work_state', include_edges: true },
    nodes: Array.from({ length: 24 }, (_unused, index) => task(`task-${String(index).padStart(2, '0')}`)),
    edges: [],
    groups: [],
    stats: { node_count: 24, edge_count: 0, waiting_on_user_count: 0, group_count: 1 },
    coverage_warnings: [],
  } as unknown as GraphViewResult;

  const spread = (container: HTMLElement) => {
    const points = Array.from(container.querySelectorAll('[data-constellation-node="true"]')).map((node) => {
      const match = /translate\(([-\d.]+), ([-\d.]+)\)/.exec(node.getAttribute('transform') ?? '');
      return { x: Number(match?.[1]), y: Number(match?.[2]) };
    });
    const cx = points.reduce((sum, point) => sum + point.x, 0) / points.length;
    const cy = points.reduce((sum, point) => sum + point.y, 0) / points.length;
    return points.reduce((sum, point) => sum + Math.hypot(point.x - cx, point.y - cy), 0) / points.length;
  };

  afterEach(() => {
    vi.useRealTimers();
    window.localStorage.clear();
  });

  it('lays the map out again when G is lowered, and remembers the setting', () => {
    vi.useFakeTimers();
    const { container } = render(<ConstellationView result={sparse} navigation={{}} onGraphChanged={vi.fn()} />);
    const normal = spread(container);
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'G: 1.00' }).parentElement as Element);
    const slider = screen.getByRole('slider', { name: 'Gravity' });
    fireEvent.change(slider, { target: { value: '0.5' } });
    fireEvent.pointerUp(slider);
    expect(screen.getByRole('button', { name: 'G: 0.50' })).toBeTruthy();
    expect(spread(container)).toBeGreaterThan(normal * 1.2);
    expect(window.localStorage.getItem('basil.pensieve.constellationGravity')).toBe('0.5');
  });

  it('starts at the gravity chosen last time', () => {
    window.localStorage.setItem('basil.pensieve.constellationGravity', '1.5');
    render(<ConstellationView result={sparse} navigation={{}} onGraphChanged={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'G: 1.50' })).toBeTruthy();
  });
});
