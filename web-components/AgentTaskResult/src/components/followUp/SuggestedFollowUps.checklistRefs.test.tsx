// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeChecklistItem, makeChecklistSnapshot } from '../checklist/checklistTestData';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const getChecklist = vi.fn();
vi.mock('../../services/api', () => ({ isApiReady: () => true }));
vi.mock('../../services/checklistApi', () => ({
  getChecklist: (...args: unknown[]) => getChecklist(...args),
  isChecklistConflict: () => false,
}));
vi.mock('../../services/websocket', () => ({
  wsManager: { subscribe: () => () => undefined, onConnect: () => () => undefined },
}));

import { SuggestedFollowUps } from './SuggestedFollowUps';
import { refreshChecklist, resetChecklistStoreForTests } from '../../store/checklistStore';
import { consumeFollowUpPrefill, resetFollowUpPrefillRequests, useFollowUpPrefillRequest } from '../../store/followUpPrefillStore';

const ITEM_ID = '90d4c589-1111-2222-3333-444444444444';
let container: HTMLElement;
let root: Root;
let prefill = '';

function Capture() {
  const request = useFollowUpPrefillRequest('root-1');
  if (request) {
    prefill = request.text;
    consumeFollowUpPrefill('root-1', request.nonce);
  }
  return null;
}

beforeEach(() => {
  resetFollowUpPrefillRequests();
  prefill = '';
  container = document.createElement('div');
  document.body.appendChild(container);
  getChecklist.mockResolvedValue(makeChecklistSnapshot([makeChecklistItem({ id: ITEM_ID, title: 'Sign off four production items', status: 'waiting_user' })]));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetChecklistStoreForTests();
  vi.clearAllMocks();
});

describe('SuggestedFollowUps checklist item ids', () => {
  it('shows an item id as its shortened title on one line, keeps the full text on hover, and sends the line as written', async () => {
    act(() => {
      root = createRoot(container);
      root.render(<><SuggestedFollowUps taskKey="root-1" suggestions={['Close 90d4c589 today']} /><Capture /></>);
    });
    const chip = () => container.querySelector('button.suggested-follow-up-chip') as HTMLButtonElement;
    expect(chip().textContent).toContain('90d4c589');

    await act(async () => {
      await refreshChecklist('root-1');
    });

    expect(chip().querySelector('.suggested-follow-up-text')?.textContent).toBe('Close Sign off four productio… today');
    expect(chip().title).toContain('Close 90d4c589 today');

    act(() => chip().click());
    expect(prefill).toBe('Close 90d4c589 today');
  });
});
