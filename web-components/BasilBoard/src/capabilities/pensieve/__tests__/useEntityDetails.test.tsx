import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fetchEntityDetails, type EntityDetails } from '../entityDetailsApi';
import { useEntityDetails } from '../useEntityDetails';

vi.mock('../entityDetailsApi', () => ({ fetchEntityDetails: vi.fn() }));

function details(id: string): EntityDetails {
  return { entity_id: id, entity_type: 'todo', display_name: id, fields: [], attributes: [], owner_task: null };
}

describe('useEntityDetails', () => {
  it('loads the details and reports each result', async () => {
    vi.mocked(fetchEntityDetails).mockResolvedValue(details('e1'));
    const onLoaded = vi.fn();
    const { result } = renderHook(() => useEntityDetails('e1', 0, { onLoaded }));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.details?.entity_id).toBe('e1'));
    expect(result.current.loading).toBe(false);
    expect(onLoaded).toHaveBeenCalledWith(details('e1'));
  });

  it('reports null when the entity is gone', async () => {
    vi.mocked(fetchEntityDetails).mockResolvedValue(null);
    const onLoaded = vi.fn();
    const { result } = renderHook(() => useEntityDetails('gone', 0, { onLoaded }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.details).toBeNull();
    expect(onLoaded).toHaveBeenCalledWith(null);
  });

  it('keeps the old details on screen while a version change reloads them', async () => {
    vi.mocked(fetchEntityDetails).mockResolvedValueOnce(details('e1'));
    const { result, rerender } = renderHook(({ version }) => useEntityDetails('e1', version), { initialProps: { version: 0 } });
    await waitFor(() => expect(result.current.details?.entity_id).toBe('e1'));
    let release: (value: EntityDetails) => void = () => undefined;
    vi.mocked(fetchEntityDetails).mockReturnValueOnce(new Promise<EntityDetails>((resolve) => { release = resolve; }));
    rerender({ version: 1 });
    expect(result.current.loading).toBe(true);
    expect(result.current.details?.entity_id).toBe('e1');
    await act(async () => release({ ...details('e1'), display_name: 'renamed' }));
    expect(result.current.details?.display_name).toBe('renamed');
  });

  it('never shows one entity\'s details under another, and ignores a late answer for the old one', async () => {
    let releaseFirst: (value: EntityDetails) => void = () => undefined;
    vi.mocked(fetchEntityDetails).mockReturnValueOnce(new Promise<EntityDetails>((resolve) => { releaseFirst = resolve; }));
    vi.mocked(fetchEntityDetails).mockResolvedValueOnce(details('e2'));
    const { result, rerender } = renderHook(({ id }) => useEntityDetails(id), { initialProps: { id: 'e1' } });
    rerender({ id: 'e2' });
    await waitFor(() => expect(result.current.details?.entity_id).toBe('e2'));
    await act(async () => releaseFirst(details('e1')));
    expect(result.current.details?.entity_id).toBe('e2');
  });
});
