import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearConversationMessages } from '../../recordEditAdapters';
import { resolveEditTarget } from '../../resolveEditTarget';
import ClearMessagesControl from '../ClearMessagesControl';

vi.mock('../../recordEditAdapters', () => ({ clearConversationMessages: vi.fn() }));
vi.mock('../../resolveEditTarget', () => ({ resolveEditTarget: vi.fn() }));

const loaded = (sourceRecordId: string | null) => ({ entityId: 'e1', entityType: 'conversation', displayName: 'Chat', record: { source_record_id: sourceRecordId } }) as never;

afterEach(() => vi.clearAllMocks());

describe('ClearMessagesControl', () => {
  it('asks first, says the conversation stays, and can be backed out of', () => {
    render(<ClearMessagesControl entityId="e1" onCleared={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear messages' }));
    expect(screen.getByRole('alertdialog').textContent).toContain('The conversation stays.');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(clearConversationMessages).not.toHaveBeenCalled();
  });

  it('clears the transcript of the conversation behind the entity, reports it, and tells the host', async () => {
    vi.mocked(resolveEditTarget).mockResolvedValue(loaded('conv-1'));
    vi.mocked(clearConversationMessages).mockResolvedValue();
    const onCleared = vi.fn();
    render(<ClearMessagesControl entityId="e1" onCleared={onCleared} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear messages' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(onCleared).toHaveBeenCalledTimes(1));
    expect(clearConversationMessages).toHaveBeenCalledWith('conv-1');
    expect(screen.getByRole('status').textContent).toBe('Messages cleared.');
  });

  it('says why when the conversation has no record or the clear is refused, and clears nothing', async () => {
    vi.mocked(resolveEditTarget).mockResolvedValueOnce(loaded(null));
    const onCleared = vi.fn();
    render(<ClearMessagesControl entityId="e1" onCleared={onCleared} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear messages' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect((await screen.findByRole('alert')).textContent).toBe('This conversation has no record to clear.');

    vi.mocked(resolveEditTarget).mockResolvedValueOnce(loaded('conv-1'));
    vi.mocked(clearConversationMessages).mockRejectedValueOnce(new Error('This conversation has an active agent. Stop it first.'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear messages' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('This conversation has an active agent. Stop it first.'));
    expect(onCleared).not.toHaveBeenCalled();
  });
});
