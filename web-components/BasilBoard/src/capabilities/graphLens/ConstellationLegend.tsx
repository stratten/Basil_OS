import type { DynamicLegendItem } from './constellationScene';

export interface ConstellationLegendProps {
  dynamicItems?: DynamicLegendItem[];
}

export default function ConstellationLegend({ dynamicItems = [] }: ConstellationLegendProps) {
  return (
    <div className="constellation-legend" aria-label="Map key">
      <span className="constellation-legend__item">
        <span className="constellation-legend__dot constellation-legend__dot--hub" aria-hidden="true" />
        Subject
      </span>
      <span className="constellation-legend__item">
        <span className="constellation-legend__dot constellation-legend__dot--attention" aria-hidden="true" />
        Needs you
      </span>
      <span className="constellation-legend__item">
        <span className="constellation-legend__dot constellation-legend__dot--active" aria-hidden="true" />
        Active work
      </span>
      <span className="constellation-legend__item">
        <span className="constellation-legend__dot constellation-legend__dot--context" aria-hidden="true" />
        Context &amp; meetings
      </span>
      <span className="constellation-legend__item">
        <span className="constellation-legend__dot constellation-legend__dot--done" aria-hidden="true" />
        Done
      </span>
      {dynamicItems.map((item) => (
        <span key={item.key} className="constellation-legend__item constellation-legend__item--rule">
          <span
            className={`constellation-legend__dot constellation-legend__dot--rule-${item.color ?? 'primary'}${item.glow !== 'none' ? ' is-glowing' : ''}`}
            aria-hidden="true"
          />
          {item.label}
        </span>
      ))}
    </div>
  );
}
