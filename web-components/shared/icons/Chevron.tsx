import type { CSSProperties } from 'react';
import './chevron.css';

/** The one chevron every disclosure, dropdown, expander and stepper in Basil draws. Its point is this wide, in degrees. 90 would be a square corner; the pointy chevron this replaces was about 68. Change the angle here and every chevron follows. */
export const CHEVRON_APEX_DEGREES = 100;

/** Half the horizontal span of the stroke, in a 16 unit box. The height follows from the angle. */
const HALF_SPAN = 4.8;

const HALF_APEX_RADIANS = (CHEVRON_APEX_DEGREES / 2) * (Math.PI / 180);
const ARM_RISE = HALF_SPAN / Math.tan(HALF_APEX_RADIANS);
const APEX_Y = 8 + ARM_RISE / 2;
const ARM_Y = APEX_Y - ARM_RISE;

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** A down-pointing chevron centered in a 16 unit box. The other directions are rotations of it. */
export const CHEVRON_PATH = `M${round(8 - HALF_SPAN)} ${round(ARM_Y)}L8 ${round(APEX_Y)}L${round(8 + HALF_SPAN)} ${round(ARM_Y)}`;

export type ChevronDirection = 'down' | 'right' | 'up' | 'left';

const ROTATION_DEGREES: Record<ChevronDirection, number> = {
  down: 0,
  right: -90,
  up: 180,
  left: 90,
};

export interface ChevronProps {
  direction?: ChevronDirection;
  /** Width and height in pixels, before the text scale. */
  size?: number;
  strokeWidth?: number;
  color?: string;
  className?: string;
  style?: CSSProperties;
}

/** Draws the shared chevron. A change of direction turns smoothly, so a disclosure that flips between right and down animates without the caller doing anything. */
export function Chevron({
  direction = 'down',
  size = 10,
  strokeWidth = 2,
  color = 'currentColor',
  className,
  style,
}: ChevronProps) {
  return (
    <svg
      className={className ? `basil-chevron ${className}` : 'basil-chevron'}
      viewBox="0 0 16 16"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      style={{
        width: `calc(${size}px * var(--text-scale, 1))`,
        height: `calc(${size}px * var(--text-scale, 1))`,
        transform: `rotate(${ROTATION_DEGREES[direction]}deg)`,
        ...style,
      }}
    >
      <path d={CHEVRON_PATH} />
    </svg>
  );
}

export default Chevron;
