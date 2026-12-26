import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as graphApi from '@shared/graph/entityGraphApi';
import ViewFiltersDialog from '../ViewFiltersDialog';
import type { AttributeDefinitionItem } from '../pensieveApi';
import { EMPTY_USER_CONTROLS } from '../viewFilters';

vi.mock('@shared/graph/entityGraphApi', () => ({ fetchAttributeValues: vi.fn() }));

function definition(overrides: Partial<AttributeDefinitionItem>): AttributeDefinitionItem {
  return { id: overrides.key ?? 'd', entity_type: null, key: 'region', label: 'Region', value_type: 'text', description: '', is_builtin: false, ...overrides };
}

describe('ViewFiltersDialog Fields section', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.mocked(graphApi.fetchAttributeValues).mockResolvedValue({ key: 'region', value_type: 'text', values: [{ value: 'emea', label: 'emea', count: 3 }] });
  });

  it('shows only fields that are filterable and in scope for the types in view', () => {
    render(
      <ViewFiltersDialog
        controls={EMPTY_USER_CONTROLS}
        onApply={vi.fn()}
        onClose={vi.fn()}
        entityTypes={['agent_task']}
        attributeDefinitions={[
          definition({ key: 'region', label: 'Region' }),
          definition({ key: 'off', label: 'Switched off', ui_filterable: false }),
          definition({ key: 'meeting_only', label: 'Meeting only', entity_type: 'meeting' }),
        ]}
      />,
    );
    expect(screen.getByText('Fields')).toBeTruthy();
    expect(screen.getByText('Region')).toBeTruthy();
    expect(screen.queryByText('Switched off')).toBeNull();
    expect(screen.queryByText('Meeting only')).toBeNull();
  });

  it('hands back the chosen field values on Apply', async () => {
    const onApply = vi.fn();
    render(
      <ViewFiltersDialog controls={EMPTY_USER_CONTROLS} onApply={onApply} onClose={vi.fn()} entityTypes={['agent_task']} attributeDefinitions={[definition({ key: 'region', label: 'Region' })]} />,
    );
    await act(async () => {
      fireEvent.click(screen.getByText('Region'));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'emea (3)' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'emea (3)' }));
    fireEvent.click(screen.getByRole('button', { name: 'No value' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply.mock.calls[0][0].scope.attributeFilters).toEqual([
      { key: 'region', label: 'Region', values: [{ value: 'emea', label: 'emea' }], includeMissing: true },
    ]);
  });

  it('has no Fields section when no field can be filtered', () => {
    render(<ViewFiltersDialog controls={EMPTY_USER_CONTROLS} onApply={vi.fn()} onClose={vi.fn()} attributeDefinitions={[]} />);
    expect(screen.queryByText('Fields')).toBeNull();
  });
});
