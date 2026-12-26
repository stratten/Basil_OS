import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import PensieveTab from '../PensieveTab';
import * as lensApi from '../pensieveApi';
import { resetPensieveSteeringSession } from '../steering/usePensieveSteeringSession';
import * as bridge from '../../../services/bridge';
import { hostNodes, makeResult } from '../list/__tests__/listFixtures';

vi.mock('../pensieveApi');
vi.mock('../../../services/bridge', () => ({
  openExistingAgentTaskWidget: vi.fn(),
  openDetachedAgentTaskWindow: vi.fn(),
  openMeetingWorkspace: vi.fn(),
  openConversationThreadWindow: vi.fn(),
  openExternalUrl: vi.fn(),
  enqueueAgentTaskOriginNavigation: vi.fn(),
}));
vi.mock('../../../services/websocket', () => ({
  basilBoardWebSocket: {
    subscribe: vi.fn(() => () => undefined),
    onConnect: vi.fn(() => () => undefined),
  },
}));
vi.mock('../entityDetailsApi', () => ({ fetchEntityDetails: vi.fn(async () => null) }));
vi.mock('../GraphEntityReplyPanel', () => ({ default: () => null }));
vi.mock('../constellation/ConstellationNodeRemoval', () => ({ default: () => null }));

describe('PensieveTab list views share the map\'s inspector, menu and marks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    resetPensieveSteeringSession();
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.mocked(lensApi.listSavedGraphViews).mockResolvedValue([]);
    vi.mocked(lensApi.queryGraphView).mockResolvedValue(makeResult(hostNodes()));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it('selects a row in the grouped cards and opens the record only from the row\'s icon', async () => {
    render(<PensieveTab />);
    const title = await screen.findByRole('button', { name: 'Approve the budget' });
    const row = title.closest('li') as HTMLElement;
    fireEvent.click(title);
    expect(screen.getByRole('button', { name: 'Add link' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect on map' })).toBeNull();
    expect(bridge.openDetachedAgentTaskWindow).not.toHaveBeenCalled();

    fireEvent.click(within(row).getByRole('button', { name: 'Open Approve the budget in a separate window' }));
    expect(bridge.openDetachedAgentTaskWindow).toHaveBeenCalledWith('task-1');
  });

  it('wears the map\'s marks and offers the needs-you bar and the key in the grouped cards', async () => {
    render(<PensieveTab />);
    await screen.findByRole('button', { name: 'Approve the budget' });
    expect(screen.getByRole('img', { name: 'Open decision for you' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Running now' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Triage decisions (2)' })).toBeTruthy();
    expect(screen.getByLabelText('Item key')).toBeTruthy();
  });

  it('turns the row menu\'s Focus here into the tab\'s Linked to filter', async () => {
    render(<PensieveTab />);
    const title = await screen.findByRole('button', { name: 'Approve the budget' });
    fireEvent.contextMenu(title.closest('li') as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: 'Focus here' }));
    expect(screen.getByText(/Linked to: Approve the budget/)).toBeTruthy();
  });

  it('gives the table the same row actions', async () => {
    render(<PensieveTab />);
    await screen.findByRole('button', { name: 'Approve the budget' });
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    const title = await screen.findByRole('button', { name: 'Plan the launch' });
    expect(screen.getByRole('table')).toBeTruthy();
    fireEvent.contextMenu(title.closest('tr') as HTMLElement);
    expect(screen.getByRole('dialog', { name: 'Actions for Plan the launch' })).toBeTruthy();
  });
});
