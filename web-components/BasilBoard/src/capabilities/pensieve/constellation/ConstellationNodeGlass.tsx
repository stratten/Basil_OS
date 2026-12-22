/** The id of the lens gradient. Defined once in the canvas's `<defs>`. */
export const CONSTELLATION_GLASS_GRADIENT_ID = 'constellation-glass-dome';

interface ConstellationNodeGlassProps {
  radius: number;
  /** Whether the orb is a rounded square, as a To-Do is. */
  square: boolean;
  /** True while something is embedded in the orb: the "!" core, the effort number, the staged-answer dot, or the follow-up clock. The lens fades in with it. */
  active: boolean;
}

/** A low-opacity glass lens laid over everything embedded in an orb, so those marks read as sitting inside it rather than printed on its surface: a soft highlight at the upper left, a darker rim at the lower right, and a faint specular streak. */
export default function ConstellationNodeGlass({ radius, square, active }: ConstellationNodeGlassProps) {
  const half = Math.max(4, radius * 0.86);
  return (
    <g className={`constellation-node__glass${active ? ' is-active' : ''}`} aria-hidden="true" pointerEvents="none">
      {square ? (
        <rect x={-half} y={-half} width={half * 2} height={half * 2} rx={half * 0.34} fill={`url(#${CONSTELLATION_GLASS_GRADIENT_ID})`} className="constellation-node__glass-body" />
      ) : (
        <circle cx={0} cy={0} r={radius} fill={`url(#${CONSTELLATION_GLASS_GRADIENT_ID})`} className="constellation-node__glass-body" />
      )}
      <ellipse
        cx={-radius * 0.3}
        cy={-radius * 0.46}
        rx={radius * 0.4}
        ry={radius * 0.17}
        transform={`rotate(-30 ${(-radius * 0.3).toFixed(2)} ${(-radius * 0.46).toFixed(2)})`}
        className="constellation-node__glass-streak"
      />
    </g>
  );
}
