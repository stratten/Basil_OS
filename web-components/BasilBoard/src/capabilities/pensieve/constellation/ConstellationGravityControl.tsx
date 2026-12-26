import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { DEFAULT_GRAVITY, GRAVITY_STEP, MAX_GRAVITY, MIN_GRAVITY, clampGravity, formatGravity } from './constellationGravity';

/** How long a drag rests before the map is laid out again, so dragging the slider does not re-solve the layout on every tick. */
export const GRAVITY_COMMIT_DELAY_MS = 250;
/** How long the slider stays open after the pointer leaves, so moving from the chip to the slider does not close it. */
const CLOSE_DELAY_MS = 180;

export interface ConstellationGravityControlProps {
  gravity: number;
  onChange: (gravity: number) => void;
}

/** A "G" chip that opens a vertical slider below it. Hovering or focusing the chip opens the slider for as long as the pointer or focus stays; clicking the chip keeps it open until it is clicked again, Escape is pressed, or the person clicks elsewhere. G is how strongly the map's clusters are pulled toward the middle and toward each other: lower it to let them fall further apart, raise it to draw them closer. */
export default function ConstellationGravityControl({ gravity, onChange }: ConstellationGravityControlProps) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [draft, setDraft] = useState(gravity);
  const wrapRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | null>(null);
  const commitTimer = useRef<number | null>(null);
  const pinnedRef = useRef(false);
  const draftRef = useRef(gravity);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // A change from outside replaces what the slider shows, unless the person is mid-drag, in which case their own value wins.
  useEffect(() => {
    if (commitTimer.current !== null) return;
    draftRef.current = gravity;
    setDraft(gravity);
  }, [gravity]);

  const clearTimers = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    if (commitTimer.current !== null) window.clearTimeout(commitTimer.current);
    closeTimer.current = null;
    commitTimer.current = null;
  };
  useEffect(() => clearTimers, []);

  const commitNow = () => {
    if (commitTimer.current !== null) {
      window.clearTimeout(commitTimer.current);
      commitTimer.current = null;
    }
    if (draftRef.current !== gravity) onChangeRef.current(draftRef.current);
  };

  const pin = (value: boolean) => {
    pinnedRef.current = value;
    setPinned(value);
  };
  const show = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
    setOpen(true);
  };
  const hideSoon = () => {
    if (pinnedRef.current) return;
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      if (!pinnedRef.current) setOpen(false);
    }, CLOSE_DELAY_MS);
  };
  const close = () => {
    commitNow();
    pin(false);
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
    setOpen(false);
  };

  // While the slider is kept open, a press anywhere outside it closes it.
  useEffect(() => {
    if (!pinned) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && event.target instanceof Node && wrapRef.current.contains(event.target)) return;
      commitNow();
      pin(false);
      setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
    // `commitNow` reads the latest draft from a ref, so it need not be a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinned, gravity]);

  const move = (value: number) => {
    const next = clampGravity(value);
    draftRef.current = next;
    setDraft(next);
    if (commitTimer.current !== null) window.clearTimeout(commitTimer.current);
    commitTimer.current = window.setTimeout(() => {
      commitTimer.current = null;
      if (draftRef.current !== gravity) onChangeRef.current(draftRef.current);
    }, GRAVITY_COMMIT_DELAY_MS);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      close();
    }
  };

  const label = formatGravity(draft);
  const share = ((draft - MIN_GRAVITY) / (MAX_GRAVITY - MIN_GRAVITY)) * 100;
  return (
    <div
      ref={wrapRef}
      className="constellation-gravity"
      onMouseEnter={show}
      onMouseLeave={hideSoon}
      onFocus={show}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          commitNow();
          hideSoon();
        }
      }}
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        className={`pensieve-btn pensieve-btn--subtle constellation-gravity__chip${pinned ? ' is-pinned' : ''}`}
        aria-haspopup="true"
        aria-expanded={open}
        title="Gravity: how strongly the clusters pull toward each other and toward the middle. Lower it to let them fall further apart, raise it to draw them closer. Hover to adjust, or click to keep the slider open."
        onClick={() => {
          if (pinned) close();
          else {
            pin(true);
            show();
          }
        }}
      >
        G: {label}
      </button>
      {open && (
        <div className="constellation-gravity__popover" role="group" aria-label="Gravity">
          <span className="constellation-gravity__end" aria-hidden="true">More</span>
          <div className="constellation-gravity__rail">
            <input
              type="range"
              className="constellation-gravity__slider"
              style={{ '--gravity-fill': `${share}%` } as CSSProperties}
              aria-label="Gravity"
              aria-orientation="vertical"
              aria-valuetext={`G ${label}`}
              min={MIN_GRAVITY}
              max={MAX_GRAVITY}
              step={GRAVITY_STEP}
              value={draft}
              title="Higher gravity draws the clusters closer. Lower gravity lets them fall further apart."
              onChange={(event) => move(Number(event.target.value))}
              onPointerUp={commitNow}
              onKeyUp={commitNow}
            />
          </div>
          <span className="constellation-gravity__end" aria-hidden="true">Less</span>
          <button
            type="button"
            className="constellation-gravity__reset"
            disabled={draft === DEFAULT_GRAVITY}
            title="Return gravity to the default spacing"
            onClick={() => {
              move(DEFAULT_GRAVITY);
              commitNow();
            }}
          >
            Reset
          </button>
        </div>
      )}
    </div>
  );
}
