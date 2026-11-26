import { useLayoutEffect, useRef, type RefObject } from 'react';
import { prefersReducedMotion } from './reducedMotion';

/** Marks each item of an animated list with a stable key, so the list can tell which item is which from one render to the next. */
export const LIST_ITEM_KEY_ATTRIBUTE = 'data-flip-key';
/** Marks the fading copy this hook leaves behind where an item that traveled used to be. */
export const LIST_GHOST_ATTRIBUTE = 'data-flip-ghost';

const EASING = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const MIN_SHIFT_PX = 1;
const DEFAULT_QUICK_MS = 150;
const DEFAULT_MOVE_MS = 400;

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface Snapshot {
  order: string[];
  boxes: Map<string, Box>;
}

function motionMs(name: string, fallback: number): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return fallback;
  if (raw.endsWith('ms')) return value;
  return raw.endsWith('s') ? value * 1000 : fallback;
}

/**
 * The keys that kept their relative order, found as the longest run of items that is in the same order before and after. Those items only slide, because something else moved around them. Every other item jumped over its neighbors, so it is the one that travels.
 */
export function keysThatKeptOrder(before: readonly string[], after: readonly string[]): Set<string> {
  const newIndex = new Map(after.map((key, index) => [key, index] as const));
  const shared = before.filter(key => newIndex.has(key));
  const positions = shared.map(key => newIndex.get(key) as number);
  const lengths: number[] = [];
  const previous: number[] = [];
  let best = -1;
  positions.forEach((position, index) => {
    lengths[index] = 1;
    previous[index] = -1;
    for (let earlier = 0; earlier < index; earlier += 1) {
      if (positions[earlier] < position && lengths[earlier] + 1 > lengths[index]) {
        lengths[index] = lengths[earlier] + 1;
        previous[index] = earlier;
      }
    }
    if (best === -1 || lengths[index] > lengths[best]) best = index;
  });
  const kept = new Set<string>();
  for (let index = best; index !== -1; index = previous[index]) kept.add(shared[index]);
  return kept;
}

/** Where each item sits in the layout. The offset sizes are used because, unlike bounding rectangles, they ignore the transform of an animation that is still running, so a render that changes nothing never mistakes a slide in progress for a move. */
function measure(container: HTMLElement): { items: Map<string, HTMLElement>; snapshot: Snapshot } {
  const items = new Map<string, HTMLElement>();
  const boxes = new Map<string, Box>();
  const order: string[] = [];
  for (const child of Array.from(container.children)) {
    const key = child.getAttribute(LIST_ITEM_KEY_ATTRIBUTE);
    if (!key || !(child instanceof HTMLElement)) continue;
    items.set(key, child);
    order.push(key);
    boxes.set(key, boxOf(child));
  }
  return { items, snapshot: { order, boxes } };
}

function restart(item: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions): void {
  if (typeof item.getAnimations === 'function') item.getAnimations().forEach(animation => animation.cancel());
  item.animate(keyframes, options);
}

/** A copy of an item to look at, kept after the item itself is gone or has moved on. Ids and names are removed so it cannot clash with the live item, for example by joining its radio group. */
function copyForLooking(item: HTMLElement): HTMLElement {
  const copy = item.cloneNode(true) as HTMLElement;
  for (const element of [copy, ...Array.from(copy.querySelectorAll<HTMLElement>('*'))]) {
    element.removeAttribute('id');
    element.removeAttribute('name');
    element.removeAttribute(LIST_ITEM_KEY_ATTRIBUTE);
    element.setAttribute('tabindex', '-1');
  }
  copy.setAttribute(LIST_GHOST_ATTRIBUTE, '');
  copy.setAttribute('aria-hidden', 'true');
  copy.setAttribute('inert', '');
  return copy;
}

function fadeOutCopyAt(container: HTMLElement, copy: HTMLElement, box: Box, duration: number): void {
  Object.assign(copy.style, {
    position: 'absolute',
    top: `${box.top}px`,
    left: `${box.left}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
    margin: '0',
    pointerEvents: 'none',
  });
  container.appendChild(copy);
  const fade = copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration, easing: EASING, fill: 'forwards' });
  fade.onfinish = () => copy.remove();
  fade.oncancel = () => copy.remove();
}

function boxOf(item: HTMLElement): Box {
  return { top: item.offsetTop, left: item.offsetLeft, width: item.offsetWidth, height: item.offsetHeight };
}

function clearGhosts(container: HTMLElement): void {
  container.querySelectorAll(`[${LIST_GHOST_ATTRIBUTE}]`).forEach(ghost => ghost.remove());
}

export interface ListReorderOptions {
  /** The farthest an item that only shifted is slid, in pixels. Items pushed farther than this, such as everything below a long stretch that has just opened, take their new place at once instead of sweeping across the screen. */
  maxSlidePx?: number;
  /** The most items that leave at once that get a fading copy. Past it the rest are simply gone, so closing a stretch of hundreds does not clone them all. */
  maxLeavingCopies?: number;
}

/**
 * Animates a list whose items change order, size or number, so nothing snaps. Each child of the container carries `data-flip-key`, and `keys` lists those keys in the order they are rendered now. After every render the hook compares where each item is now with where it was:
 * - An item that only shifted because others moved slides from its old place to its new one.
 * - An item that jumped to another place fades out where it was, as a copy, while the others close the gap, and then fades in at its new place.
 * - An item that is new fades in.
 * - An item that left the list fades out where it was, as a copy, while the others close the gap.
 * It does nothing for the first render of a container (including one that is put back after being removed), when the reader asks for reduced motion, or where the browser cannot animate. The container needs `position: relative`, which also makes it the offset parent the positions are read against, and lets the fading copy sit at the old place.
 */
export function useListReorderAnimation(containerRef: RefObject<HTMLElement | null>, keys: readonly string[], options: ListReorderOptions = {}): void {
  const { maxSlidePx = Number.POSITIVE_INFINITY, maxLeavingCopies = Number.POSITIVE_INFINITY } = options;
  const previous = useRef<Snapshot | null>(null);
  const committedKeys = useRef<string[]>([]);
  const lastContainer = useRef<HTMLElement | null>(null);
  const leaving = useRef(new Map<string, { copy: HTMLElement; box: Box }>());

  // An item that has left is already gone from the page by the time the effect below runs, so its copy is made now, while rendering, when the page still shows it. Nothing is changed, and a render that is thrown away leaves only an unused copy behind.
  const container = containerRef.current;
  if (container && typeof container.animate === 'function') {
    const present = new Set(keys);
    for (const key of committedKeys.current) {
      if (leaving.current.size >= maxLeavingCopies) break;
      if (present.has(key) || leaving.current.has(key)) continue;
      const item = Array.from(container.children).find(child => child.getAttribute(LIST_ITEM_KEY_ATTRIBUTE) === key);
      if (item instanceof HTMLElement) leaving.current.set(key, { copy: copyForLooking(item), box: boxOf(item) });
    }
  }

  useLayoutEffect(() => {
    const element = containerRef.current;
    // A list that has been taken out of the page and put back, or replaced by another, is a new list, so what was measured in the old one is not a place anything moved from.
    if (lastContainer.current !== element) {
      lastContainer.current = element;
      previous.current = null;
    }
    if (!element) return;
    const { items, snapshot } = measure(element);
    const before = previous.current;
    previous.current = snapshot;
    committedKeys.current = [...keys];
    const departed = [...leaving.current.entries()].filter(([key]) => !items.has(key));
    leaving.current.clear();
    if (!before || prefersReducedMotion()) return;

    const quick = motionMs('--motion-quick', DEFAULT_QUICK_MS);
    const move = motionMs('--motion-move', DEFAULT_MOVE_MS);
    const kept = keysThatKeptOrder(before.order, snapshot.order);

    for (const [, { copy, box }] of departed) {
      if (typeof copy.animate === 'function') fadeOutCopyAt(element, copy, box, quick);
    }
    for (const [key, item] of items) {
      if (typeof item.animate !== 'function') continue;
      const then = before.boxes.get(key);
      const now = snapshot.boxes.get(key) as Box;
      if (!then) {
        restart(item, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: move, easing: EASING });
        continue;
      }
      const shift = then.top - now.top;
      if (Math.abs(shift) < MIN_SHIFT_PX) continue;
      if (kept.has(key)) {
        if (Math.abs(shift) > maxSlidePx) continue;
        restart(item, [{ transform: `translateY(${shift}px)` }, { transform: 'none' }], { duration: move, easing: EASING });
      } else {
        fadeOutCopyAt(element, copyForLooking(item), then, quick);
        restart(item, [{ opacity: 0 }, { opacity: 1 }], { duration: move, delay: quick, easing: EASING, fill: 'backwards' });
      }
    }
  });

  useLayoutEffect(() => {
    const element = containerRef.current;
    return () => {
      if (element) clearGhosts(element);
    };
  }, [containerRef]);
}
