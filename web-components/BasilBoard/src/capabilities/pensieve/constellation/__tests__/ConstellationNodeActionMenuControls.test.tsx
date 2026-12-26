import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ConstellationNodeActionMenu from '../ConstellationNodeActionMenu';
import type { ConstellationNode } from '../constellationScene';

vi.mock('../../GraphEntityReplyPanel', () => ({ default: () => null }));
vi.mock('../../entityDetailsApi', () => ({ fetchEntityDetails: vi.fn(async () => null) }));

const node = { id: 'n1', entityType: 'agent_task', displayName: 'Plan the launch', sourceRecordId: 'task-1', workState: 'done' } as ConstellationNode;

function renderMenu(overrides: { isConnecting?: boolean; onToggleConnect?: (() => void) | undefined; onInspect?: () => void; onFocusHere?: () => void; onClose?: () => void } = {}) {
  const props = { onInspect: vi.fn(), onFocusHere: vi.fn(), onToggleConnect: vi.fn(), onClose: vi.fn(), ...overrides };
  render(
    <ConstellationNodeActionMenu
      node={node}
      anchor={{ x: 20, y: 20 }}
      viewportSize={{ width: 800, height: 600 }}
      isConnecting={overrides.isConnecting ?? false}
      navigation={{ openTask: vi.fn() }}
      onInspect={props.onInspect}
      onFocusHere={props.onFocusHere}
      onToggleConnect={props.onToggleConnect}
      onRemoved={vi.fn()}
      onClose={props.onClose}
    />,
  );
  return props;
}

describe('ConstellationNodeActionMenu controls', () => {
  it('puts archive and delete in the header, just before the open button, with no Data section', () => {
    renderMenu();
    const dialog = screen.getByRole('dialog');
    const header = dialog.querySelector('.constellation-node-menu__header') as HTMLElement;
    const names = Array.from(header.querySelectorAll('button')).map((button) => button.getAttribute('aria-label'));
    expect(names.slice(0, 3)).toEqual(['Archive task', 'Delete task', 'Open Plan the launch in a separate window']);
    expect(dialog.querySelector('[aria-label="Data"]')).toBeNull();
  });

  it('asks about a delete inside the header, on its own line, and the question can wrap', () => {
    renderMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Delete task' }));
    const header = screen.getByRole('dialog').querySelector('.constellation-node-menu__header') as HTMLElement;
    expect(header.querySelector('.constellation-removal__confirm')).toBeTruthy();
    expect(header.querySelector('.inline-delete-confirm--stacked')).toBeTruthy();
  });

  it('draws Inspect, Focus here, and Connect on map as icon-only buttons that keep their names', () => {
    const { onInspect, onFocusHere, onToggleConnect } = renderMenu();
    for (const name of ['Inspect', 'Focus here', 'Connect on map']) {
      const button = screen.getByRole('button', { name });
      expect(button.textContent).toBe('');
      expect(button.querySelector('svg')).toBeTruthy();
      expect(button.getAttribute('title')).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Inspect' }));
    expect(onInspect).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Focus here' }));
    expect(onFocusHere).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Connect on map' }));
    expect(onToggleConnect).toHaveBeenCalledTimes(1);
  });

  it('shows Cancel connect while connecting', () => {
    renderMenu({ isConnecting: true });
    expect(screen.getByRole('button', { name: 'Cancel connect' }).getAttribute('aria-pressed')).toBe('true');
  });
});
