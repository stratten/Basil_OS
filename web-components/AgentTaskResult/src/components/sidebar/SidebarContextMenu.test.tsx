// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTaskListItem } from '../../types';
import { SidebarContextMenu, type SidebarContextMenuState } from './SidebarContextMenu';

const openDetachedAgentTask = vi.hoisted(() => vi.fn());
vi.mock('../../services/bridge', () => ({ openDetachedAgentTask }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const item: AgentTaskListItem = {
  id: 'task-1',
  original_prompt: 'Review the report',
  timestamp: '2026-12-01T10:00:00Z',
  status: 'completed',
  result_preview: 'Done',
  file_count: 0,
  follow_up_count: 0,
};

let container: HTMLDivElement;
let root: Root;

function renderMenu(menu: Partial<SidebarContextMenuState> = {}, isArchivedView = false) {
  const handlers = { onClose: vi.fn(), onRename: vi.fn(), onArchive: vi.fn(), onDelete: vi.fn() };
  act(() => {
    root.render(<SidebarContextMenu menu={{ x: 10, y: 20, item, ...menu }} isArchivedView={isArchivedView} {...handlers} />);
  });
  return handlers;
}

const buttons = () => Array.from(container.querySelectorAll<HTMLButtonElement>('.context-menu-item'));
const labeled = (text: string) => buttons().find(button => button.textContent === text);
const click = (element: Element | undefined) => act(() => { element?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

beforeEach(() => {
  openDetachedAgentTask.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('SidebarContextMenu', () => {
  it('is placed where the menu was opened and offers all four actions for an ordinary row, with Delete last', () => {
    renderMenu();
    const menu = container.querySelector<HTMLElement>('.context-menu');
    expect(menu?.style.left).toBe('10px');
    expect(menu?.style.top).toBe('20px');
    expect(buttons().map(button => button.textContent)).toEqual(['Open in separate window', 'Rename', 'Archive', 'Delete']);
  });

  it('opens the root task in its own window and closes', () => {
    const { onClose } = renderMenu({ rootTaskId: 'root-1' });
    click(labeled('Open in separate window'));
    expect(openDetachedAgentTask).toHaveBeenCalledWith('root-1');
    expect(onClose).toHaveBeenCalled();
  });

  it('archives the root chain and says so, and reads Unarchive in the Archived list', () => {
    const { onArchive } = renderMenu({ rootTaskId: 'root-1' });
    click(labeled('Archive'));
    expect(onArchive).toHaveBeenCalledWith('root-1', false);

    renderMenu({}, true);
    expect(labeled('Unarchive')).toBeDefined();
  });

  it('offers the opposite action for a match from the other list', () => {
    const inTasks = renderMenu({ otherSide: true });
    expect(labeled('Unarchive')).toBeDefined();
    click(labeled('Unarchive'));
    expect(inTasks.onArchive).toHaveBeenCalledWith('task-1', true);

    renderMenu({ otherSide: true }, true);
    expect(labeled('Archive')).toBeDefined();
  });

  it('hides Archive and Delete for a task that is still running, which can still be renamed', () => {
    renderMenu({ canArchive: false, canDelete: false });
    expect(buttons().map(button => button.textContent)).toEqual(['Open in separate window', 'Rename']);
  });

  it('starts renaming the pressed row, without closing the menu itself so the sidebar decides when it goes', () => {
    const { onRename } = renderMenu({ rootTaskId: 'root-1' });
    click(labeled('Rename'));
    expect(onRename).toHaveBeenCalledWith('task-1');
  });

  it('does not offer Rename for a match from the other list, which has no row here to edit', () => {
    renderMenu({ otherSide: true });
    expect(labeled('Rename')).toBeUndefined();
    expect(buttons().map(button => button.textContent)).toEqual(['Open in separate window', 'Unarchive', 'Delete']);
  });

  it('deletes the pressed row', () => {
    const { onDelete } = renderMenu();
    click(labeled('Delete'));
    expect(onDelete).toHaveBeenCalledWith('task-1');
  });

  it('closes on a click elsewhere, but not on a click inside the menu itself', () => {
    const { onClose } = renderMenu();
    click(container.querySelector('.context-menu') ?? undefined);
    expect(onClose).not.toHaveBeenCalled();
    act(() => { window.dispatchEvent(new MouseEvent('click')); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stops listening once it is gone', () => {
    const { onClose } = renderMenu();
    act(() => root.render(<span />));
    act(() => { window.dispatchEvent(new MouseEvent('click')); });
    expect(onClose).not.toHaveBeenCalled();
  });
});
