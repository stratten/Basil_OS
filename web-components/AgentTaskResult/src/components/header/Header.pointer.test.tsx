// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../shared/bubble/AnimatedBubble', () => ({ default: () => <canvas /> }));

import Header from './Header';
import { NATIVE_POINTER_EVENT, isPointerWithin } from './useNativeHeaderPointer';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

const header = () => container.querySelector<HTMLElement>('.widget-header');

function firePointer(detail: { x: number; y: number } | null) {
  act(() => {
    window.dispatchEvent(new CustomEvent(NATIVE_POINTER_EVENT, { detail }));
  });
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(
    <Header isProcessing={false} isCapturing={false} bubbleMode="ambient" baseColor="#33559B" accentColor="#FFFFFF" expandedTaskTitle="Vendor invoice" />,
  ));
  // jsdom has no layout, so give the header the 640 by 52 rectangle it has at the top of a task window.
  header()!.getBoundingClientRect = () => ({ left: 0, top: 0, right: 640, bottom: 52, width: 640, height: 52, x: 0, y: 0, toJSON: () => ({}) });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('header pointer reported by the window host', () => {
  it('marks the header as hovered when the pointer is anywhere inside it, not only over a control', () => {
    expect(header()?.className).not.toContain('is-pointer-over');
    firePointer({ x: 320, y: 20 });
    expect(header()?.className).toContain('is-pointer-over');
    firePointer({ x: 2, y: 50 });
    expect(header()?.className).toContain('is-pointer-over');
  });

  it('clears the mark when the pointer moves below the header or leaves the window', () => {
    firePointer({ x: 320, y: 20 });
    firePointer({ x: 320, y: 300 });
    expect(header()?.className).not.toContain('is-pointer-over');
    firePointer({ x: 320, y: 20 });
    firePointer(null);
    expect(header()?.className).not.toContain('is-pointer-over');
  });

  it('treats the right and bottom edges as outside', () => {
    const rect = { left: 0, top: 0, right: 640, bottom: 52 };
    expect(isPointerWithin({ x: 639, y: 51 }, rect)).toBe(true);
    expect(isPointerWithin({ x: 640, y: 20 }, rect)).toBe(false);
    expect(isPointerWithin({ x: 20, y: 52 }, rect)).toBe(false);
    expect(isPointerWithin(null, rect)).toBe(false);
  });
});

describe('header reveal styles', () => {
  const css = readFileSync(resolve(__dirname, '../../styles/components/shell-and-sidebar.css'), 'utf8');

  it('reveals the run and removal actions for the host-reported pointer as well as for CSS hover', () => {
    for (const target of ['.header-run-actions', '.header-right.has-removal-actions', '.header-right.has-stop-action', '.agent-task-stop-action']) {
      expect(css).toContain(`.widget-header:is(:hover, .is-pointer-over) ${target}`);
    }
    expect(css).not.toMatch(/\.widget-header:hover /);
  });
});
