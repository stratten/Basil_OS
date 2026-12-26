import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { fetchEntityDetails, type EntityDetails } from '../../entityDetailsApi';
import ConstellationNodeActionMenu from '../ConstellationNodeActionMenu';
import type { ConstellationNode } from '../constellationScene';

vi.mock('../../GraphEntityReplyPanel', () => ({ default: () => null }));
vi.mock('../../entityDetailsApi', () => ({ fetchEntityDetails: vi.fn(async () => null) }));
vi.mock('../ConstellationNodeRemoval', () => ({ default: () => null }));

const node = { id: 'n1', entityType: 'agent_task', displayName: 'Plan the launch', sourceRecordId: 'task-1' } as ConstellationNode;

let contentHeight = 200;
const resizeCallbacks: Array<() => void> = [];

describe('ConstellationNodeActionMenu placement', () => {
  beforeEach(() => {
    contentHeight = 200;
    resizeCallbacks.length = 0;
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => contentHeight);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => 320);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resizeCallbacks.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const renderMenu = (anchor: { x: number; y: number }) =>
    render(
      <ConstellationNodeActionMenu
        node={node}
        anchor={anchor}
        viewportSize={{ width: 800, height: 600 }}
        isConnecting={false}
        navigation={{ openTask: vi.fn() }}
        onInspect={vi.fn()}
        onFocusHere={vi.fn()}
        onToggleConnect={vi.fn()}
        onRemoved={vi.fn()}
        onClose={vi.fn()}
      />,
    );

  it('lifts a menu opened near the bottom so all of it is on screen', () => {
    renderMenu({ x: 700, y: 550 });
    const menu = screen.getByRole('dialog');
    expect(menu.style.top).toBe(`${600 - 200 - 8}px`);
    expect(menu.style.left).toBe(`${800 - 320 - 8}px`);
  });

  it('moves up again when its content grows after opening', () => {
    renderMenu({ x: 20, y: 300 });
    const menu = screen.getByRole('dialog');
    expect(menu.style.top).toBe('300px');
    contentHeight = 420;
    act(() => resizeCallbacks.forEach((callback) => callback()));
    expect(menu.style.top).toBe(`${600 - 420 - 8}px`);
  });

  it('caps its height to the visible area and scrolls when the content is taller', () => {
    renderMenu({ x: 20, y: 300 });
    contentHeight = 2000;
    act(() => resizeCallbacks.forEach((callback) => callback()));
    const menu = screen.getByRole('dialog');
    expect(menu.style.maxHeight).toBe(`${600 - 16}px`);
    expect(menu.style.top).toBe('8px');
  });
});

describe('ConstellationNodeActionMenu header', () => {
  const renderWith = (navigation: Record<string, unknown>, onClose = vi.fn()) => {
    render(
      <ConstellationNodeActionMenu
        node={node}
        anchor={{ x: 20, y: 20 }}
        viewportSize={{ width: 800, height: 600 }}
        isConnecting={false}
        navigation={navigation}
        onInspect={vi.fn()}
        onFocusHere={vi.fn()}
        onToggleConnect={vi.fn()}
        onRemoved={vi.fn()}
        onClose={onClose}
      />,
    );
    return onClose;
  };

  it('puts the type and the controls in the first row and the name alone in the second', () => {
    renderWith({ openTask: vi.fn() });
    const header = screen.getByRole('dialog').querySelector('.constellation-node-menu__header')!;
    const children = Array.from(header.children);
    expect(children[0]).toHaveClass('constellation-node-menu__type');
    expect(children[1]).toHaveClass('constellation-node-menu__header-controls');
    expect(children[2].tagName).toBe('H3');
    expect(children[2]).toHaveTextContent('Plan the launch');
    expect(children[0]).not.toHaveTextContent('Plan the launch');
  });

  it('opens the record in a separate window and closes the menu', () => {
    const openTask = vi.fn();
    const onClose = renderWith({ openTask });
    fireEvent.click(screen.getByRole('button', { name: 'Open Plan the launch in a separate window' }));
    expect(openTask).toHaveBeenCalledWith('task-1');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('offers no open button when the host cannot open this kind of item, and still closes', () => {
    const onClose = renderWith({});
    expect(screen.queryByRole('button', { name: /in a separate window/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('ConstellationNodeActionMenu reply context', () => {
  const detailsWith = (latestResult: EntityDetails['latest_result']): EntityDetails => ({
    entity_id: 'n1',
    entity_type: 'agent_task',
    display_name: 'Plan the launch',
    fields: [],
    attributes: [],
    owner_task: null,
    latest_result: latestResult,
  });

  const renderMenu = () =>
    render(
      <ConstellationNodeActionMenu
        node={node}
        anchor={{ x: 20, y: 20 }}
        viewportSize={{ width: 800, height: 600 }}
        isConnecting={false}
        navigation={{ openTask: vi.fn() }}
        onInspect={vi.fn()}
        onFocusHere={vi.fn()}
        onToggleConnect={vi.fn()}
        onRemoved={vi.fn()}
        onClose={vi.fn()}
      />,
    );

  it('shows the task\'s latest result inside the reply section, so the user can see what they are replying to', async () => {
    vi.mocked(fetchEntityDetails).mockResolvedValueOnce(detailsWith({
      text: 'The launch checklist is **ready** for your review.',
      truncated: false,
      turn_id: 'task-1',
      turn_number: 1,
      turn_count: 1,
      is_latest_turn: true,
      status: 'completed',
      timestamp: null,
    }));
    renderMenu();
    const reply = screen.getByRole('region', { name: 'Reply or follow up' });
    const result = await within(reply).findByLabelText('Latest result');
    expect(result.querySelector('strong')?.textContent).toBe('ready');
  });

  it('shows no result block when the task has not produced one', async () => {
    vi.mocked(fetchEntityDetails).mockResolvedValueOnce(detailsWith(null));
    renderMenu();
    await waitFor(() => expect(fetchEntityDetails).toHaveBeenCalled());
    expect(screen.queryByLabelText('Latest result')).toBeNull();
  });
});
