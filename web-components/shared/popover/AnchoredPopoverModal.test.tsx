// @vitest-environment jsdom

import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnchoredPopoverModal } from './AnchoredPopoverModal';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;
let anchor: HTMLButtonElement;
let outside: HTMLButtonElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  anchor = document.createElement('button');
  anchor.textContent = 'Anchor';
  document.body.appendChild(anchor);
  outside = document.createElement('button');
  outside.textContent = 'Outside';
  document.body.appendChild(outside);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  anchor.remove();
  outside.remove();
});

describe('AnchoredPopoverModal', () => {
  it('renders into document.body when open and closes on Escape, outside pointer, and close button', () => {
    const onClose = vi.fn();
    const anchorRef = createRef<HTMLElement>();
    anchorRef.current = anchor;

    act(() => {
      root.render(
        <AnchoredPopoverModal
          isOpen
          anchorRef={anchorRef}
          title="Standing Rules"
          subtitle="Task chain"
          onClose={onClose}
        >
          <p>Popover body content</p>
        </AnchoredPopoverModal>,
      );
    });

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.parentElement).toBe(document.body);
    expect(dialog!.textContent).toContain('Popover body content');

    const header = dialog!.querySelector<HTMLElement>('.basil-anchored-popover__header')!;
    const closeBtn = dialog!.querySelector<HTMLButtonElement>('button[aria-label="Close Standing Rules"]');
    expect(closeBtn).not.toBeNull();
    expect(header.firstElementChild).toBe(closeBtn);

    act(() => {
      dialog!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => {
      outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    act(() => {
      closeBtn!.click();
    });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('keeps the popover open when clicking inputs or textareas inside it', () => {
    const onClose = vi.fn();
    const anchorRef = createRef<HTMLElement>();
    anchorRef.current = anchor;

    act(() => {
      root.render(
        <AnchoredPopoverModal
          isOpen
          anchorRef={anchorRef}
          title="Standing Rules"
          onClose={onClose}
        >
          <input aria-label="Rule title" />
          <textarea aria-label="Rule instruction" />
        </AnchoredPopoverModal>,
      );
    });

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const titleInput = dialog.querySelector<HTMLInputElement>('input[aria-label="Rule title"]')!;
    const bodyInput = dialog.querySelector<HTMLTextAreaElement>('textarea[aria-label="Rule instruction"]')!;

    act(() => {
      titleInput.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      titleInput.click();
      bodyInput.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      bodyInput.click();
    });

    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not render when closed', () => {
    const anchorRef = createRef<HTMLElement>();
    anchorRef.current = anchor;

    act(() => {
      root.render(
        <AnchoredPopoverModal isOpen={false} anchorRef={anchorRef} title="Standing Rules" onClose={vi.fn()}>
          <p>Hidden</p>
        </AnchoredPopoverModal>,
      );
    });

    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it('anchors upward-opening popovers via CSS bottom with a clamped maxHeight so height animations grow upward without jitter', () => {
    const anchorRef = createRef<HTMLElement>();
    anchorRef.current = anchor;
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
      top: 680,
      bottom: 704,
      left: 40,
      right: 140,
      width: 100,
      height: 24,
      x: 40,
      y: 680,
      toJSON: () => ({}),
    });

    act(() => {
      root.render(
        <AnchoredPopoverModal
          isOpen
          anchorRef={anchorRef}
          title="Standing Rules"
          preferredPlacement="above"
          onClose={vi.fn()}
        >
          <p>Upward popover</p>
        </AnchoredPopoverModal>,
      );
    });

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.style.bottom).not.toBe('');
    expect(dialog.style.top).toBe('');
    expect(dialog.style.maxHeight).not.toBe('');
  });
});
