import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchEntityDetails, type EntityDetails } from '../../entityDetailsApi';
import ReplyLatestResult from '../ReplyLatestResult';

vi.mock('../../entityDetailsApi', () => ({ fetchEntityDetails: vi.fn(async () => null) }));

const details = (latestResult: EntityDetails['latest_result']): EntityDetails => ({
  entity_id: 'task-entity',
  entity_type: 'agent_task',
  display_name: 'Plan the launch',
  fields: [],
  attributes: [],
  owner_task: null,
  latest_result: latestResult,
});

describe('ReplyLatestResult', () => {
  beforeEach(() => {
    vi.mocked(fetchEntityDetails).mockReset();
  });

  it('shows the latest result of the item, rendered as Markdown', async () => {
    vi.mocked(fetchEntityDetails).mockResolvedValue(details({
      text: 'Found **three** options.',
      truncated: false,
      turn_id: 'turn-1',
      turn_number: 1,
      turn_count: 1,
      is_latest_turn: true,
      status: 'completed',
      timestamp: null,
    }));
    const { container } = render(<ReplyLatestResult entityId="task-entity" />);
    await screen.findByLabelText('Latest result');
    expect(container.querySelector('strong')?.textContent).toBe('three');
    expect(fetchEntityDetails).toHaveBeenCalledWith('task-entity', expect.anything());
  });

  it('shows nothing for an item with no result, such as a checklist item or a failed load', async () => {
    vi.mocked(fetchEntityDetails).mockResolvedValue(details(null));
    const { container, rerender } = render(<ReplyLatestResult entityId="item-1" />);
    await waitFor(() => expect(fetchEntityDetails).toHaveBeenCalledTimes(1));
    expect(container.firstChild).toBeNull();
    vi.mocked(fetchEntityDetails).mockResolvedValue(null);
    rerender(<ReplyLatestResult entityId="item-2" />);
    await waitFor(() => expect(fetchEntityDetails).toHaveBeenCalledTimes(2));
    expect(container.firstChild).toBeNull();
  });

  it('never shows one item\'s result under another while the next one loads', async () => {
    vi.mocked(fetchEntityDetails).mockResolvedValueOnce(details({
      text: 'First answer.', truncated: false, turn_id: 't1', turn_number: 1, turn_count: 1, is_latest_turn: true, status: 'completed', timestamp: null,
    }));
    const { rerender } = render(<ReplyLatestResult entityId="first" />);
    await screen.findByText('First answer.');
    vi.mocked(fetchEntityDetails).mockReturnValueOnce(new Promise(() => undefined));
    rerender(<ReplyLatestResult entityId="second" />);
    expect(screen.queryByText('First answer.')).toBeNull();
  });
});
