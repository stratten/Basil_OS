import { describe, expect, it, vi } from 'vitest';
import { createRef } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import PensieveToolbar from '../PensieveToolbar';
import { DEFAULT_VIEWS } from '../../pensieveViews';

function renderToolbar(overrides: Partial<React.ComponentProps<typeof PensieveToolbar>> = {}) {
  const props: React.ComponentProps<typeof PensieveToolbar> = {
    viewOptions: [
      ...DEFAULT_VIEWS,
      { id: 'saved:v1', label: 'Cloud First Tracker', spec: { ...DEFAULT_VIEWS[0].spec, title: 'Cloud First Tracker' } },
    ],
    activeViewId: DEFAULT_VIEWS[0].id,
    onSelectView: vi.fn(),
    layoutMode: 'grouped_cards',
    onLayoutModeChange: vi.fn(),
    saveViewAnchorRef: createRef<HTMLButtonElement>(),
    savePopoverOpen: false,
    onToggleSavePopover: vi.fn(),
    activeSavedViewName: null,
    schemaModalOpen: false,
    onOpenSchemaModal: vi.fn(),
    relinkProgress: null,
    onStartBackfillLinks: vi.fn(),
    onCancelBackfillLinks: vi.fn(),
    showSpec: false,
    onToggleSpec: vi.fn(),
    ...overrides,
  };
  render(<PensieveToolbar {...props} />);
  return props;
}

describe('PensieveToolbar', () => {
  it('picks a view from one picker, with built-in and saved views grouped', () => {
    const props = renderToolbar();
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    expect(screen.getByText('Built-in views')).toBeTruthy();
    expect(screen.getByText('Saved views')).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: 'Cloud First Tracker' }));
    expect(props.onSelectView).toHaveBeenCalledWith('saved:v1');
  });

  it('keeps Save view and the layout switch together on the left and shows the view tools as icon buttons on the right', () => {
    const props = renderToolbar();
    const save = screen.getByRole('button', { name: 'Save view' });
    const layout = screen.getByRole('group', { name: 'Layout mode' });
    const tools = screen.getByRole('group', { name: 'View tools' });
    expect(save.parentElement).toBe(layout.parentElement);
    expect(save.compareDocumentPosition(layout) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(layout.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    expect(props.onLayoutModeChange).toHaveBeenCalledWith('table');

    fireEvent.click(within(tools).getByRole('button', { name: 'Types and fields' }));
    expect(props.onOpenSchemaModal).toHaveBeenCalledTimes(1);
    fireEvent.click(within(tools).getByRole('button', { name: 'Backfill links' }));
    expect(props.onStartBackfillLinks).toHaveBeenCalledTimes(1);
    fireEvent.click(within(tools).getByRole('button', { name: 'Inspect spec JSON' }));
    expect(props.onToggleSpec).toHaveBeenCalledTimes(1);
  });

  it('gives each view tool an instant tooltip carrying its description, and reports the spec toggle as pressed', () => {
    renderToolbar({ showSpec: true });
    const tools = within(screen.getByRole('group', { name: 'View tools' }));
    const types = tools.getByRole('button', { name: 'Types and fields' });
    expect(types.hasAttribute('data-tooltip-instant')).toBe(true);
    expect(types.getAttribute('title')).toContain('manage custom entity types');
    expect(tools.getByRole('button', { name: 'Backfill links' }).getAttribute('title')).toContain('Zettel graph linking');
    const spec = tools.getByRole('button', { name: 'Hide spec JSON' });
    expect(spec.getAttribute('aria-pressed')).toBe('true');
    expect(spec.getAttribute('title')).toContain('exact query');
  });

  it('shows the layout choices as icons only, each named by its tooltip and accessible name, with the active one pressed', () => {
    renderToolbar({ layoutMode: 'table' });
    const group = screen.getByRole('group', { name: 'Layout mode' });
    const buttons = within(group).getAllByRole('button');

    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Grouped Cards', 'Table', 'Constellation']);
    for (const button of buttons) {
      expect(button.getAttribute('title')).toBe(button.getAttribute('aria-label'));
      expect(button.textContent).toBe('');
      expect(button.querySelector('svg')).not.toBeNull();
    }
    expect(buttons.map((button) => button.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
  });

  it('shows an active link backfill so it can be canceled, and disables starting another', () => {
    const props = renderToolbar({ relinkProgress: { active: true, processed: 3, total: 10 } as never });
    fireEvent.click(screen.getByRole('button', { name: 'Linking 3/10 (Cancel)' }));
    expect(props.onCancelBackfillLinks).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('button', { name: 'Backfill links' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
