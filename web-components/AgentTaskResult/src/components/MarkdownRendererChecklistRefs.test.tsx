// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeChecklistItem, makeChecklistSnapshot } from './checklist/checklistTestData';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const getChecklist = vi.fn();
const openChecklistWindow = vi.fn();
vi.mock('../services/api', () => ({ isApiReady: () => true }));
vi.mock('../services/checklistApi', () => ({
  getChecklist: (...args: unknown[]) => getChecklist(...args),
  isChecklistConflict: () => false,
}));
vi.mock('../services/websocket', () => ({
  wsManager: { subscribe: () => () => undefined, onConnect: () => () => undefined },
}));
vi.mock('../services/bridge', () => ({ copyToClipboard: vi.fn(), openFile: vi.fn(), openExternalUrl: vi.fn() }));
vi.mock('../store/checklistViewStore', () => ({ openChecklistWindow: (...args: unknown[]) => openChecklistWindow(...args) }));

import MarkdownRenderer from './MarkdownRenderer';
import { refreshChecklist, resetChecklistStoreForTests } from '../store/checklistStore';

const ITEM_ID = 'd398759e-1111-2222-3333-444444444444';
let container: HTMLElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  getChecklist.mockResolvedValue(makeChecklistSnapshot([makeChecklistItem({ id: ITEM_ID, title: 'Confirm the venue', status: 'waiting_user' })]));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetChecklistStoreForTests();
  vi.clearAllMocks();
});

describe('MarkdownRenderer checklist item ids', () => {
  it('shows a loaded item\'s title where the agent wrote its id, and opens that item when the title is clicked', async () => {
    act(() => {
      root = createRoot(container);
      root.render(<MarkdownRenderer content="Where to answer: checklist item d398759e has a yes/no question." />);
    });
    expect(container.textContent).toContain('d398759e');

    await act(async () => {
      await refreshChecklist('root-1');
    });

    const chip = container.querySelector<HTMLElement>('.checklist-item-ref');
    expect(chip?.textContent).toBe('Confirm the venue');
    expect(container.textContent).not.toContain('d398759e');

    act(() => {
      chip?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(openChecklistWindow).toHaveBeenCalledWith('root-1', ITEM_ID);
  });
});
