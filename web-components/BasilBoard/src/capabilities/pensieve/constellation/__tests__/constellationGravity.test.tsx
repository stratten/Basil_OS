import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { solveForceLayout, type ForceNodeSpec } from '../constellationForceLayout';
import ConstellationGravityControl, { GRAVITY_COMMIT_DELAY_MS } from '../ConstellationGravityControl';
import { DEFAULT_GRAVITY, MAX_GRAVITY, MIN_GRAVITY, clampGravity, formatGravity, loadGravity, saveGravity, spacingForGravity } from '../constellationGravity';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function world(clusters: number, perCluster: number): ForceNodeSpec[] {
  return Array.from({ length: clusters }, (_unused, index) => [
    { id: `c${index}`, radius: 25, anchorId: null } as ForceNodeSpec,
    ...Array.from({ length: perCluster }, (_u, member) => ({ id: `c${index}-m${member}`, radius: 10, anchorId: `c${index}` })),
  ]).flat();
}

/** The mean distance from the middle of the layout to each cluster's owner. */
function meanReach(nodes: readonly ForceNodeSpec[], positions: Map<string, { x: number; y: number }>): number {
  const roots = nodes.filter((node) => node.anchorId === null).map((node) => positions.get(node.id) as { x: number; y: number });
  const cx = roots.reduce((sum, point) => sum + point.x, 0) / roots.length;
  const cy = roots.reduce((sum, point) => sum + point.y, 0) / roots.length;
  return roots.reduce((sum, point) => sum + Math.hypot(point.x - cx, point.y - cy), 0) / roots.length;
}

describe('gravity setting', () => {
  beforeEach(() => window.localStorage.clear());

  it('keeps a value in range, on the slider step, and falls back to the default for anything else', () => {
    expect(clampGravity(0)).toBe(MIN_GRAVITY);
    expect(clampGravity(99)).toBe(MAX_GRAVITY);
    expect(clampGravity(1.02)).toBe(1);
    expect(clampGravity('1.5')).toBe(DEFAULT_GRAVITY);
    expect(clampGravity(Number.NaN)).toBe(DEFAULT_GRAVITY);
    expect(clampGravity(undefined)).toBe(DEFAULT_GRAVITY);
  });

  it('leaves the usual space at 1, more below it, and less above it without ever reaching none', () => {
    expect(spacingForGravity(1)).toBe(1);
    expect(spacingForGravity(0.5)).toBe(2);
    expect(spacingForGravity(1.5)).toBe(0.5);
    expect(spacingForGravity(MAX_GRAVITY)).toBeGreaterThan(0);
  });

  it('always writes gravity with two decimals, so the chip keeps one width', () => {
    expect(formatGravity(1)).toBe('1.00');
    expect(formatGravity(1.5)).toBe('1.50');
    expect(formatGravity(0.25)).toBe('0.25');
    expect(new Set([0.25, 0.3, 1, 1.45, 2].map((value) => formatGravity(value).length)).size).toBe(1);
  });

  it('remembers a chosen gravity, forgets the default, and ignores garbage in storage', () => {
    expect(loadGravity()).toBe(DEFAULT_GRAVITY);
    saveGravity(0.5);
    expect(loadGravity()).toBe(0.5);
    saveGravity(DEFAULT_GRAVITY);
    expect(window.localStorage.getItem('basil.pensieve.constellationGravity')).toBeNull();
    window.localStorage.setItem('basil.pensieve.constellationGravity', 'not a number');
    expect(loadGravity()).toBe(DEFAULT_GRAVITY);
  });
});

describe('gravity in the force layout', () => {
  const nodes = world(14, 5);

  it('is the layout default when no gravity is given, or when it is 1', () => {
    const plain = solveForceLayout(nodes, []);
    const one = solveForceLayout(nodes, [], null, { gravity: 1 });
    expect([...one.positions]).toEqual([...plain.positions]);
  });

  it('lets clusters fall further apart as gravity falls and draws them closer as it rises', () => {
    const loose = meanReach(nodes, solveForceLayout(nodes, [], null, { gravity: MIN_GRAVITY }).positions);
    const normal = meanReach(nodes, solveForceLayout(nodes, []).positions);
    const tight = meanReach(nodes, solveForceLayout(nodes, [], null, { gravity: MAX_GRAVITY }).positions);
    expect(loose).toBeGreaterThan(normal * 1.3);
    expect(tight).toBeLessThan(normal * 0.95);
  });

  it('brings a map of many small items in much closer, because most of its space is the gaps between them', () => {
    const lone = Array.from({ length: 40 }, (_unused, index): ForceNodeSpec => ({ id: `l${index}`, radius: 10, anchorId: null }));
    const normal = meanReach(lone, solveForceLayout(lone, []).positions);
    const tight = meanReach(lone, solveForceLayout(lone, [], null, { gravity: MAX_GRAVITY }).positions);
    expect(tight).toBeLessThan(normal * 0.85);
  });

  it('never lets two nodes overlap at either end of the range', () => {
    for (const gravity of [MIN_GRAVITY, MAX_GRAVITY]) {
      const { positions } = solveForceLayout(nodes, [], null, { gravity });
      for (let i = 0; i < nodes.length; i += 1) {
        for (let j = i + 1; j < nodes.length; j += 1) {
          const a = positions.get(nodes[i].id) as { x: number; y: number };
          const b = positions.get(nodes[j].id) as { x: number; y: number };
          expect(Math.hypot(a.x - b.x, a.y - b.y) - nodes[i].radius - nodes[j].radius).toBeGreaterThan(0);
        }
      }
    }
  });

  it('does not reuse a remembered layout made at a different gravity', () => {
    const first = solveForceLayout(nodes, [], null, { gravity: MIN_GRAVITY });
    const second = solveForceLayout(nodes, [], first.memory, { gravity: MAX_GRAVITY });
    expect(second.memory.signature).not.toBe(first.memory.signature);
    expect([...second.positions]).not.toEqual([...first.positions]);
  });
});

describe('ConstellationGravityControl', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  const chip = () => container.querySelector<HTMLButtonElement>('.constellation-gravity__chip')!;
  const slider = () => container.querySelector<HTMLInputElement>('input[type="range"]');
  const hover = (target: Element, type: 'mouseover' | 'mouseout') => act(() => { target.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: null })); });
  const drag = (value: number) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(slider()!, String(value));
      slider()!.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  it('shows the setting on the chip with an explanation on hover, and opens a vertical slider below it', () => {
    act(() => root.render(<ConstellationGravityControl gravity={1} onChange={vi.fn()} />));
    expect(chip().textContent).toBe('G: 1.00');
    expect(chip().title).toContain('fall further apart');
    expect(slider()).toBeNull();
    hover(chip(), 'mouseover');
    expect(slider()).not.toBeNull();
    expect(slider()!.min).toBe(String(MIN_GRAVITY));
    expect(slider()!.max).toBe(String(MAX_GRAVITY));
    expect(chip().getAttribute('aria-expanded')).toBe('true');
  });

  it('opens on a click too, for a keyboard or touch screen, and closes on Escape', () => {
    act(() => root.render(<ConstellationGravityControl gravity={1} onChange={vi.fn()} />));
    act(() => chip().click());
    expect(slider()).not.toBeNull();
    act(() => { chip().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(slider()).toBeNull();
  });

  it('keeps the slider open after a click on a chip that hovering had already opened', () => {
    act(() => root.render(<ConstellationGravityControl gravity={1} onChange={vi.fn()} />));
    hover(chip(), 'mouseover');
    act(() => chip().click());
    expect(slider()).not.toBeNull();
    hover(chip(), 'mouseout');
    act(() => { vi.advanceTimersByTime(1000); });
    expect(slider()).not.toBeNull();
    expect(chip().className).toContain('is-pinned');
  });

  it('closes a kept-open slider with a second click on the chip, or a press anywhere else, but not a press inside it', () => {
    act(() => root.render(<ConstellationGravityControl gravity={1} onChange={vi.fn()} />));
    act(() => chip().click());
    act(() => { slider()!.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(slider()).not.toBeNull();
    act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(slider()).toBeNull();
    expect(chip().className).not.toContain('is-pinned');
    act(() => chip().click());
    expect(slider()).not.toBeNull();
    act(() => chip().click());
    expect(slider()).toBeNull();
  });

  it('applies a value dragged before the slider was closed by a press elsewhere', () => {
    const onChange = vi.fn();
    act(() => root.render(<ConstellationGravityControl gravity={1} onChange={onChange} />));
    act(() => chip().click());
    drag(0.7);
    act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(onChange).toHaveBeenCalledWith(0.7);
  });

  it('stays open while the pointer crosses from the chip to the slider, then closes after it leaves', () => {
    act(() => root.render(<ConstellationGravityControl gravity={1} onChange={vi.fn()} />));
    hover(chip(), 'mouseover');
    hover(chip(), 'mouseout');
    hover(slider()!, 'mouseover');
    act(() => { vi.advanceTimersByTime(500); });
    expect(slider()).not.toBeNull();
    hover(slider()!, 'mouseout');
    act(() => { vi.advanceTimersByTime(500); });
    expect(slider()).toBeNull();
  });

  it('shows the value while dragging but lays the map out again only once the drag rests', () => {
    const onChange = vi.fn();
    act(() => root.render(<ConstellationGravityControl gravity={1} onChange={onChange} />));
    hover(chip(), 'mouseover');
    drag(0.6);
    drag(0.5);
    expect(chip().textContent).toBe('G: 0.50');
    expect(onChange).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(GRAVITY_COMMIT_DELAY_MS + 10); });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(0.5);
  });

  it('applies the value at once when the drag is released', () => {
    const onChange = vi.fn();
    act(() => root.render(<ConstellationGravityControl gravity={1} onChange={onChange} />));
    hover(chip(), 'mouseover');
    drag(1.5);
    act(() => { slider()!.dispatchEvent(new Event('pointerup', { bubbles: true })); });
    expect(onChange).toHaveBeenCalledWith(1.5);
  });

  it('resets to the default, and offers Reset only when the setting is not the default', () => {
    const onChange = vi.fn();
    act(() => root.render(<ConstellationGravityControl gravity={1} onChange={onChange} />));
    hover(chip(), 'mouseover');
    const reset = () => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((node) => node.textContent === 'Reset')!;
    expect(reset().disabled).toBe(true);
    act(() => root.render(<ConstellationGravityControl gravity={0.5} onChange={onChange} />));
    expect(chip().textContent).toBe('G: 0.50');
    expect(reset().disabled).toBe(false);
    act(() => reset().click());
    expect(onChange).toHaveBeenCalledWith(DEFAULT_GRAVITY);
  });
});
