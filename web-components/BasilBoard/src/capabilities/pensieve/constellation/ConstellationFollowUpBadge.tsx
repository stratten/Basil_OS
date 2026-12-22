import { useCountdown } from '@shared/format/useCountdown';
import { followUpBadgeText, followUpSentence } from './constellationFollowUp';

const PILL_HEIGHT_PX = 17;
const ICON_SLOT_PX = 17;
const TEXT_CHAR_PX = 6.3;
const TEXT_PADDING_PX = 7;
/** How much of the orb's diameter the badge may fill. */
const FIT_FRACTION = 0.8;

interface ConstellationFollowUpBadgeProps {
  /** When the task's soonest scheduled follow-up check is due, in epoch milliseconds. */
  dueMs: number;
  /** Radius of the orb the badge sits in the middle of, in map units. The badge is sized from it, so it grows and shrinks with the orb as the map is zoomed, like the ring around a task that needs you. */
  radius: number;
}

/** A clock and a live countdown centered in a task's orb while a follow-up check is scheduled. It shows the time to go within 15 minutes and the clock time beyond that. */
export default function ConstellationFollowUpBadge({ dueMs, radius }: ConstellationFollowUpBadgeProps) {
  // Ticks once a second so the countdown stays current, and stops once the check is due.
  useCountdown(dueMs);
  const text = followUpBadgeText(dueMs);
  const width = ICON_SLOT_PX + text.length * TEXT_CHAR_PX + TEXT_PADDING_PX;
  const scale = (2 * radius * FIT_FRACTION) / width;
  const midY = -PILL_HEIGHT_PX / 2;

  return (
    <g
      className="constellation-follow-up-badge"
      transform={`translate(${(-(width * scale) / 2).toFixed(2)}, ${((PILL_HEIGHT_PX * scale) / 2).toFixed(2)}) scale(${scale.toFixed(4)})`}
      aria-hidden="true"
      pointerEvents="none"
      data-testid="constellation-follow-up-badge"
    >
      <rect x={0} y={-PILL_HEIGHT_PX} width={width} height={PILL_HEIGHT_PX} rx={PILL_HEIGHT_PX / 2} className="constellation-follow-up-badge__bg" />
      <circle cx={ICON_SLOT_PX / 2 + 1} cy={midY} r={4.6} className="constellation-follow-up-badge__icon" />
      <path
        d={`M${ICON_SLOT_PX / 2 + 1} ${midY - 2.6} V${midY} L${ICON_SLOT_PX / 2 + 3.2} ${midY + 1.4}`}
        className="constellation-follow-up-badge__icon"
      />
      <text x={ICON_SLOT_PX} y={midY + 0.5} dominantBaseline="middle" className="constellation-follow-up-badge__text">
        {text}
      </text>
    </g>
  );
}

/** The inspector's version of the badge: a sentence such as "Checking again in 4:30" that counts down. */
export function ConstellationFollowUpPill({ dueMs }: { dueMs: number }) {
  useCountdown(dueMs);
  return (
    <span className="pensieve-stat-pill" data-testid="constellation-follow-up-pill" title="Basil has a follow-up check scheduled for this task.">
      {followUpSentence(dueMs)}
    </span>
  );
}
