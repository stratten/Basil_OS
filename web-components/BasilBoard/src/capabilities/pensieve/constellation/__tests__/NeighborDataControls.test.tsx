import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reviewGraphEdge } from '@shared/graph/entityGraphApi';
import type { ConstellationEdge, ConstellationNode } from '../constellationScene';
import NeighborDataControls from '../NeighborDataControls';

vi.mock('@shared/graph/entityGraphApi', () => ({ reviewGraphEdge: vi.fn() }));
vi.mock('../ConstellationNodeRemoval', () => ({
  default: ({ controls, variant }: { controls?: string; variant?: string }) => <span data-testid="removal" data-controls={controls} data-variant={variant} />,
}));

const neighbor = (overrides: Partial<ConstellationNode> = {}) =>
  ({ id: 'n2', entityType: 'topic', displayName: 'Budget', sourceRecordId: null, ...overrides }) as unknown as ConstellationNode;
const edge = (recordBacked: boolean) => ({ id: 'edge-1', recordBacked }) as unknown as ConstellationEdge;

afterEach(() => vi.clearAllMocks());

describe('NeighborDataControls', () => {
  it('removes a link that is not a record relationship, through the edge review, and tells the host', async () => {
    vi.mocked(reviewGraphEdge).mockResolvedValue({} as never);
    const onLinkRemoved = vi.fn();
    render(<NeighborDataControls neighbor={neighbor()} edge={edge(false)} onLinkRemoved={onLinkRemoved} onRemoved={vi.fn()} />);
    expect(screen.queryByTestId('removal')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove the link to Budget' }));
    await waitFor(() => expect(onLinkRemoved).toHaveBeenCalledTimes(1));
    expect(reviewGraphEdge).toHaveBeenCalledWith('edge-1', 'dismiss');
  });

  it('offers no Remove link on a record-backed link, only Delete on the record behind the neighbor', () => {
    render(<NeighborDataControls neighbor={neighbor({ entityType: 'checklist_item', sourceRecordId: 'item-1' })} edge={edge(true)} onLinkRemoved={vi.fn()} onRemoved={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Remove the link/ })).toBeNull();
    const removal = screen.getByTestId('removal');
    expect(removal.getAttribute('data-controls')).toBe('delete');
    expect(removal.getAttribute('data-variant')).toBe('row');
  });

  it('offers both on an ordinary link to a record', () => {
    render(<NeighborDataControls neighbor={neighbor({ entityType: 'todo', sourceRecordId: 'todo-1' })} edge={edge(false)} onLinkRemoved={vi.fn()} onRemoved={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Remove the link to Budget' })).toBeTruthy();
    expect(screen.getByTestId('removal')).toBeTruthy();
  });

  it('draws nothing for a record-backed link to an item that exists only in the graph', () => {
    const { container } = render(<NeighborDataControls neighbor={neighbor()} edge={edge(true)} onLinkRemoved={vi.fn()} onRemoved={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  it('keeps the link and says why when the removal fails', async () => {
    vi.mocked(reviewGraphEdge).mockRejectedValue(new Error('The graph is busy.'));
    const onLinkRemoved = vi.fn();
    render(<NeighborDataControls neighbor={neighbor()} edge={edge(false)} onLinkRemoved={onLinkRemoved} onRemoved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove the link to Budget' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The graph is busy.');
    expect(onLinkRemoved).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Remove the link to Budget' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
