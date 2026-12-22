import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ConstellationMapControls, { type ConstellationMapControlsProps } from '../ConstellationMapControls';

function renderControls(overrides: Partial<ConstellationMapControlsProps> = {}) {
  const props: ConstellationMapControlsProps = {
    layoutMode: 'clusters',
    onLayoutModeChange: vi.fn(),
    rendererMode: '2d',
    onRendererModeChange: vi.fn(),
    canGoBack: false,
    canGoForward: false,
    backTitle: 'Back',
    forwardTitle: 'Forward',
    onGoBack: vi.fn(),
    onGoForward: vi.fn(),
    hubCandidates: [
      { id: 'hub-1', displayName: 'Cloud First', entityType: 'project', degree: 7 },
      { id: 'hub-2', displayName: 'Miriam Alvarez', entityType: 'contact', degree: 1 },
    ],
    centerId: null,
    onCenterOn: vi.fn(),
    ...overrides,
  };
  render(<ConstellationMapControls {...props} />);
  return props;
}

describe('ConstellationMapControls', () => {
  it('lists centerable items in a searchable picker and reports the chosen one', () => {
    const props = renderControls();
    fireEvent.click(screen.getByRole('button', { name: 'Center on' }));
    const option = screen.getByRole('option', { name: 'Miriam Alvarez' });
    expect(option.getAttribute('title')).toContain('1 link in this view');
    fireEvent.click(screen.getByRole('option', { name: 'Cloud First' }));
    expect(props.onCenterOn).toHaveBeenCalledWith(expect.objectContaining({ id: 'hub-1' }));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('narrows the list by search text and by type, and picks the top match on Enter', () => {
    const props = renderControls();
    fireEvent.click(screen.getByRole('button', { name: 'Center on' }));
    fireEvent.click(screen.getByRole('button', { name: 'Contact (1)' }));
    expect(screen.queryByRole('option', { name: 'Cloud First' })).toBeNull();
    expect(screen.getByRole('option', { name: 'Miriam Alvarez' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    const search = screen.getByLabelText('Search items to center on');
    fireEvent.change(search, { target: { value: 'cloud' } });
    expect(screen.queryByRole('option', { name: 'Miriam Alvarez' })).toBeNull();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(props.onCenterOn).toHaveBeenCalledWith(expect.objectContaining({ id: 'hub-1' }));
  });

  it('says so when nothing matches, and caps very long lists', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ id: `h${i}`, displayName: `Item ${i}`, entityType: 'project', degree: i }));
    renderControls({ hubCandidates: many });
    fireEvent.click(screen.getByRole('button', { name: 'Center on' }));
    expect(screen.getAllByRole('option')).toHaveLength(150);
    expect(screen.getByText(/Showing the 150 most linked of 300/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search items to center on'), { target: { value: 'zzzz' } });
    expect(screen.getByText('No items match.')).toBeTruthy();
  });

  it('shows the current center in the trigger', () => {
    renderControls({ centerId: 'hub-2' });
    expect(screen.getByRole('button', { name: 'Center on' }).textContent).toContain('Miriam Alvarez');
  });

  it('hides the picker when there is nothing to center on', () => {
    renderControls({ hubCandidates: [] });
    expect(screen.queryByRole('button', { name: 'Center on' })).toBeNull();
  });

  it('switches layout and renderer', () => {
    const props = renderControls();
    fireEvent.click(screen.getByRole('button', { name: 'Focus Solar System' }));
    expect(props.onLayoutModeChange).toHaveBeenCalledWith('solar_system');
    fireEvent.click(screen.getByRole('button', { name: '3D WebGL' }));
    expect(props.onRendererModeChange).toHaveBeenCalledWith('3d');
  });

  it('shows Triage only when something is waiting or triage is running', () => {
    renderControls({ waitingCount: 0, decisionCount: 0, onStartTriage: vi.fn() });
    expect(screen.queryByRole('button', { name: /Triage/ })).toBeNull();
  });

  it('offers triage of open decisions and of everything waiting, each with its own count', () => {
    const onStartTriage = vi.fn();
    renderControls({ waitingCount: 99, decisionCount: 11, onStartTriage });
    fireEvent.click(screen.getByRole('button', { name: 'Triage decisions (11)' }));
    expect(onStartTriage).toHaveBeenLastCalledWith('decisions');
    fireEvent.click(screen.getByRole('button', { name: 'Triage all (99)' }));
    expect(onStartTriage).toHaveBeenLastCalledWith('all');
  });

  it('offers only triage of decisions when every waiting item is a decision', () => {
    renderControls({ waitingCount: 3, decisionCount: 3, onStartTriage: vi.fn() });
    expect(screen.getByRole('button', { name: 'Triage decisions (3)' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Triage all/ })).toBeNull();
  });

  it('offers only triage of everything when nothing waiting has a decision', () => {
    renderControls({ waitingCount: 4, decisionCount: 0, onStartTriage: vi.fn() });
    expect(screen.getByRole('button', { name: 'Triage all (4)' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Triage decisions/ })).toBeNull();
  });

  it('shows a single End triage button while triage is running', () => {
    const onEndTriage = vi.fn();
    renderControls({ waitingCount: 99, decisionCount: 11, triageActive: true, onStartTriage: vi.fn(), onEndTriage });
    expect(screen.queryByRole('button', { name: /Triage decisions|Triage all/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'End triage' }));
    expect(onEndTriage).toHaveBeenCalledTimes(1);
  });

  it('offers to send every draft, and shows and dismisses the outcome', () => {
    const onSendDrafts = vi.fn();
    const onDismissDraftMessage = vi.fn();
    renderControls({ draftCount: 3, onSendDrafts, draftMessage: { text: 'Sent 2. 1 item stayed as a draft.', isError: true }, onDismissDraftMessage });
    fireEvent.click(screen.getByRole('button', { name: 'Send drafts (3)' }));
    expect(onSendDrafts).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert').textContent).toContain('Sent 2. 1 item stayed as a draft.');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }));
    expect(onDismissDraftMessage).toHaveBeenCalledTimes(1);
  });

  it('shows no draft controls when nothing is drafted', () => {
    renderControls({ draftCount: 0, onSendDrafts: vi.fn() });
    expect(screen.queryByRole('button', { name: /Send drafts/ })).toBeNull();
  });
});
