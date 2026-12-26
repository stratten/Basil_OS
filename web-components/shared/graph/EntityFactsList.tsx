import { useDateDisplayPreferences } from '../format/dateDisplayStore';
import type { EntityDetailField } from './entityDetailsApi';
import { formatDetailValue } from './entityDetailsFormat';
import './entity-facts-list.css';

export interface EntityFactsListProps {
  fields: EntityDetailField[];
  ariaLabel?: string;
  className?: string;
}

/** Labeled facts about a record, written the same way on every surface: times in the viewer's date format with an age beside them, yes and no for booleans. Draws nothing for an empty list. */
export default function EntityFactsList({ fields, ariaLabel = 'Details', className }: EntityFactsListProps) {
  const dateDisplay = useDateDisplayPreferences();
  if (fields.length === 0) return null;
  return (
    <dl className={['entity-facts', className ?? ''].filter(Boolean).join(' ')} aria-label={ariaLabel}>
      {fields.map(field => {
        const { text, age } = formatDetailValue(field, Date.now(), dateDisplay);
        return (
          <div key={field.key} className="entity-facts__row" data-fact={field.key}>
            <dt className="entity-facts__term">{field.label}</dt>
            <dd className="entity-facts__value">
              {text}
              {age && <span className="entity-facts__age"> ({age})</span>}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
