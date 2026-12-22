// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AttachmentList from './AttachmentList';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe('AttachmentList', () => {
  let container: HTMLDivElement;
  let root: Root;

  let platformSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    // jsdom reports no platform, so the labels that name the file manager are pinned to macOS unless a test says otherwise.
    platformSpy = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    platformSpy.mockRestore();
  });

  const entries = [
    { key: 'a', path: '/tmp/brief.pdf' },
    { key: 'b', path: '/tmp/project/', pending: true },
  ];

  it('renders nothing for an empty list', () => {
    act(() => root.render(<AttachmentList entries={[]} />));
    expect(container.innerHTML).toBe('');
  });

  it('shows the shared heading, basenames with path tooltips, and marks pending rows', () => {
    act(() => root.render(<AttachmentList entries={entries} />));
    expect(container.textContent).toContain('Attachments / References');
    const names = Array.from(container.querySelectorAll('.attachment-list__row-name'));
    expect(names.map((node) => node.textContent)).toEqual(['brief.pdf', 'project']);
    expect(names[0].getAttribute('title')).toBe('/tmp/brief.pdf');
    expect(container.querySelectorAll('.attachment-list__row.is-pending')).toHaveLength(1);
  });

  it('hides the heading on request and adds modifier classes', () => {
    act(() => root.render(<AttachmentList entries={entries} showHeading={false} className="attachment-list--inset" />));
    expect(container.querySelector('.attachment-list__header')).toBeNull();
    expect(container.querySelector('.attachment-list.attachment-list--inset')).not.toBeNull();
  });

  it('omits remove, open and reveal controls unless a handler is given', () => {
    act(() => root.render(<AttachmentList entries={entries} />));
    expect(container.querySelector('button')).toBeNull();
  });

  it('calls onRemove with the entry and its index, and honors removeDisabled and custom labels', () => {
    const onRemove = vi.fn();
    const labeled = [{ key: 'a', path: '/tmp/brief.pdf', removeLabel: 'Remove /tmp/brief.pdf' }];
    act(() => root.render(<AttachmentList entries={labeled} onRemove={onRemove} />));
    const button = container.querySelector('[aria-label="Remove /tmp/brief.pdf"]') as HTMLButtonElement;
    act(() => button.click());
    expect(onRemove).toHaveBeenCalledWith(labeled[0], 0);
    act(() => root.render(<AttachmentList entries={labeled} onRemove={onRemove} removeDisabled />));
    expect((container.querySelector('[aria-label="Remove /tmp/brief.pdf"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('makes names open buttons and adds a reveal button only when handlers are supplied', () => {
    const onOpen = vi.fn();
    const onReveal = vi.fn();
    act(() => root.render(<AttachmentList entries={entries.slice(0, 1)} onOpen={onOpen} onReveal={onReveal} />));
    act(() => (container.querySelector('.attachment-list__row-name.is-link') as HTMLButtonElement).click());
    act(() => (container.querySelector('[aria-label="Reveal brief.pdf in Finder"]') as HTMLButtonElement).click());
    expect(onOpen).toHaveBeenCalledWith(entries[0]);
    expect(onReveal).toHaveBeenCalledWith(entries[0]);
  });

  it('names the reveal button for the platform file manager', () => {
    platformSpy.mockReturnValue('Linux x86_64');
    act(() => root.render(<AttachmentList entries={entries.slice(0, 1)} onReveal={vi.fn()} />));
    expect(container.querySelector('[aria-label="Reveal brief.pdf in Files"]')?.getAttribute('title')).toBe('Reveal in Files');
    platformSpy.mockReturnValue('Win32');
    act(() => root.render(<AttachmentList entries={entries.slice(0, 1)} onReveal={vi.fn()} />));
    expect(container.querySelector('[aria-label="Reveal brief.pdf in File Explorer"]')).not.toBeNull();
  });

  it('draws a connection with the first icon source on a tile, then the next after a failure, then the plain glyph', () => {
    const connection = [{ key: 'c', path: 'conn-1', kind: 'connection' as const, name: 'Bridge', iconSources: ['data:image/png;base64,ONE', 'data:image/png;base64,TWO'] }];
    act(() => root.render(<AttachmentList entries={connection} />));
    const image = () => container.querySelector<HTMLImageElement>('img.attachment-list__row-image');
    expect(container.querySelector('.attachment-list__row-icon-tile')).not.toBeNull();
    expect(image()!.getAttribute('src')).toBe('data:image/png;base64,ONE');
    expect(image()!.getAttribute('alt')).toBe('');
    act(() => { image()!.dispatchEvent(new Event('error')); });
    expect(image()!.getAttribute('src')).toBe('data:image/png;base64,TWO');
    act(() => { image()!.dispatchEvent(new Event('error')); });
    expect(image()).toBeNull();
    expect(container.querySelector('.attachment-list__row-icon svg')).not.toBeNull();
  });

  it('starts again from the first source when a connection is given a different icon', () => {
    const connection = (sources: string[]) => [{ key: 'c', path: 'conn-1', kind: 'connection' as const, name: 'Bridge', iconSources: sources }];
    act(() => root.render(<AttachmentList entries={connection(['data:image/png;base64,ONE', 'data:image/png;base64,TWO'])} />));
    act(() => { container.querySelector<HTMLImageElement>('img')!.dispatchEvent(new Event('error')); });
    expect(container.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,TWO');
    act(() => root.render(<AttachmentList entries={connection(['data:image/png;base64,THREE'])} />));
    expect(container.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,THREE');
  });

  it('keeps the plain glyph for a connection with no icon source, and never draws an image for a file', () => {
    const rows = [{ key: 'c', path: 'conn-1', kind: 'connection' as const, name: 'Bridge' }, { key: 'f', path: '/tmp/brief.pdf', iconSources: ['data:image/png;base64,ONE'] }];
    act(() => root.render(<AttachmentList entries={rows} />));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelectorAll('.attachment-list__row-icon svg')).toHaveLength(2);
  });
});
