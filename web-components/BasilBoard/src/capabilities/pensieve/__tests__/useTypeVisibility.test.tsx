import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { GraphViewNode, GraphViewResult } from '../pensieveApi';
import { useTypeVisibility } from '../useTypeVisibility';
import { EMPTY_VIEW_EXTRAS, type ViewExtras } from '../viewExtras';

function node(id: string, entityType: string, links: GraphViewNode['links'] = []): GraphViewNode {
  return {
    id, entity_type: entityType, display_name: id, summary: '', work_state: 'open', waiting_on_user: false, owner_session_id: null,
    priority_num: null, severity_num: null, effort_num: null, due_at: null, degree: 0, attributes: {}, group_keys: [], links,
  };
}

const RESULT: GraphViewResult = {
  spec: { title: 't', layout: 'constellation_3d', entity_types: ['agent_task'], group_by_mode: 'work_state', include_edges: true },
  nodes: [
    node('task-1', 'agent_task', [{ edge_id: 'e', edge_type: 'belongs_to', direction: 'outgoing', state: 'active', entity_id: 'c1', entity_type: 'client', display_name: 'Acme' }]),
    node('c1', 'client'),
  ],
  edges: [],
  groups: [],
  stats: { node_count: 2, edge_count: 0, waiting_on_user_count: 0, group_count: 0 },
  coverage_warnings: [],
};

function setup(viewTypes: string[], initial: Partial<ViewExtras> = {}) {
  return renderHook(({ types }) => {
    const [extras, setExtras] = useState<ViewExtras>({ ...EMPTY_VIEW_EXTRAS, ...initial });
    return { extras, ...useTypeVisibility(RESULT, types, extras, setExtras) };
  }, { initialProps: { types: viewTypes } });
}

describe('useTypeVisibility', () => {
  it('passes the result through untouched when nothing is hidden, and offers every rendered type to the menu', () => {
    const { result } = setup(['agent_task']);
    expect(result.current.result).toBe(RESULT);
    expect(result.current.menu.renderedTypes).toEqual(['agent_task', 'client']);
    expect(result.current.menu.hiddenContextTypes).toEqual([]);
  });

  it('filters the result when a context type is switched off, while the menu still lists that type', () => {
    const { result } = setup(['agent_task']);
    act(() => result.current.menu.onHiddenContextTypesChange(['client']));
    expect(result.current.result?.nodes.map((entry) => entry.id)).toEqual(['task-1']);
    expect(result.current.result?.nodes[0].links).toEqual([]);
    expect(result.current.menu.renderedTypes).toEqual(['agent_task', 'client']);
    expect(result.current.menu.hiddenContextTypes).toEqual(['client']);
    expect(result.current.extras.hiddenContextTypes).toEqual(['client']);
  });

  it('ignores a hidden type that the view lists, so choosing it into the view brings it back', () => {
    const { result, rerender } = setup(['agent_task'], { hiddenContextTypes: ['client'] });
    expect(result.current.result?.nodes).toHaveLength(1);
    rerender({ types: ['agent_task', 'client'] });
    expect(result.current.result).toBe(RESULT);
    expect(result.current.menu.hiddenContextTypes).toEqual([]);
  });

  it('gives a null result for no data', () => {
    const { result } = renderHook(() => {
      const [extras, setExtras] = useState<ViewExtras>(EMPTY_VIEW_EXTRAS);
      return useTypeVisibility(null, ['agent_task'], extras, setExtras);
    });
    expect(result.current.result).toBeNull();
    expect(result.current.menu.renderedTypes).toEqual([]);
  });
});
