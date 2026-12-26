import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ConstellationView from '../ConstellationView';
import type { GraphViewResult } from '../../pensieveApi';

vi.mock('../../entityDetailsApi', () => ({ fetchEntityDetails: vi.fn().mockResolvedValue(null) }));

const viewResult: GraphViewResult = {
  spec: { title: 'All Open Work', layout: 'constellation_3d', entity_types: ['agent_task'], group_by_mode: 'work_state', include_edges: true },
  nodes: [
    {
      id: 'task-a',
      entity_type: 'agent_task',
      display_name: 'Task Alpha',
      source_record_id: 'root-a',
      summary: '',
      work_state: 'in_progress',
      waiting_on_user: false,
      owner_session_id: 'root-a',
      priority_num: 3,
      severity_num: null,
      effort_num: 5,
      due_at: null,
      degree: 1,
      attributes: {},
      group_keys: ['in_progress'],
      links: [],
    },
  ],
  edges: [],
  groups: [],
  stats: { node_count: 1, edge_count: 0, waiting_on_user_count: 0, group_count: 1 },
  coverage_warnings: [],
};

function openView() {
  const utils = render(<ConstellationView result={viewResult} navigation={{}} onGraphChanged={vi.fn()} />);
  const svg = utils.container.querySelector('svg.constellation-svg') as SVGSVGElement;
  svg.setPointerCapture = vi.fn();
  const sidebar = () => utils.container.querySelector('.constellation-inspector-sidebar') as HTMLElement;
  const node = () => utils.container.querySelector('[data-constellation-node="true"]') as SVGGElement;
  return { svg, sidebar, node };
}

const press = (svg: SVGSVGElement, from: [number, number], to: [number, number], button = 0) => {
  fireEvent.pointerDown(svg, { clientX: from[0], clientY: from[1], button, pointerId: 1 });
  fireEvent.pointerUp(svg, { clientX: to[0], clientY: to[1], button, pointerId: 1 });
};

describe('clicking empty space on the 2D map', () => {
  it('closes the open item panel', () => {
    const { svg, sidebar, node } = openView();
    fireEvent.click(node());
    expect(sidebar().className).toContain('is-expanded');
    press(svg, [10, 10], [11, 10]);
    expect(sidebar().className).toContain('is-collapsed');
  });

  it('leaves the panel open after a drag to pan the map', () => {
    const { svg, sidebar, node } = openView();
    fireEvent.click(node());
    press(svg, [10, 10], [80, 10]);
    expect(sidebar().className).toContain('is-expanded');
  });

  it('leaves the panel open after a right-button press on empty space', () => {
    const { svg, sidebar, node } = openView();
    fireEvent.click(node());
    press(svg, [10, 10], [10, 10], 2);
    expect(sidebar().className).toContain('is-expanded');
  });

  it('does not close the panel when the press starts on an item', () => {
    const { svg, sidebar, node } = openView();
    fireEvent.click(node());
    fireEvent.pointerDown(node(), { clientX: 10, clientY: 10, button: 0, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 10, clientY: 10, button: 0, pointerId: 1 });
    expect(sidebar().className).toContain('is-expanded');
  });
});
