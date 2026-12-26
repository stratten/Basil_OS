import { useMemo, type CSSProperties } from 'react';
import type { DynamicLegendItem } from './constellationScene';
import { buildEntityTypeLegendItems, entityTypeColor } from './constellationTypePalette';

export interface ConstellationLegendProps {
  nodes?: ReadonlyArray<{ entityType: string }>;
  dynamicItems?: DynamicLegendItem[];
  /** Sits in the page flow above a list instead of floating over the map's corner. */
  docked?: boolean;
}

export default function ConstellationLegend({ nodes = [], dynamicItems = [], docked = false }: ConstellationLegendProps) {
  const typeItems = useMemo(() => buildEntityTypeLegendItems(nodes), [nodes]);
  return (
    <div className={`constellation-legend${docked ? ' constellation-legend--docked' : ''}`} aria-label={docked ? 'Item key' : 'Map key'}>
      {typeItems.map((item) => (
        <span key={item.entityType} className="constellation-legend__item">
          <span
            className={`constellation-legend__shape constellation-legend__shape--${item.form}`}
            style={{ '--legend-swatch': item.color } as CSSProperties}
            aria-hidden="true"
          />
          {item.label}
        </span>
      ))}
      {typeItems.length > 0 && <span className="constellation-legend__divider" aria-hidden="true" />}
      <span className="constellation-legend__item">
        <span className="constellation-legend__shape constellation-legend__shape--needs-you" aria-hidden="true" />
        Needs you
      </span>
      <span className="constellation-legend__item">
        <span className="constellation-legend__shape constellation-legend__shape--answer-staged" aria-hidden="true" />
        Answer staged
      </span>
      <span className="constellation-legend__item">
        <span className="constellation-legend__shape constellation-legend__shape--task-core" aria-hidden="true" />
        Task waiting on you
      </span>
      <span className="constellation-legend__item">
        <span
          className="constellation-legend__shape constellation-legend__shape--finished"
          style={{ '--legend-swatch': typeItems[0]?.color ?? entityTypeColor('agent_task') } as CSSProperties}
          aria-hidden="true"
        />
        Finished (faded)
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
