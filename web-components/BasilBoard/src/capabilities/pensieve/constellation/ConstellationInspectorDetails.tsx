import { useEffect, useState } from 'react';
import { useDateDisplayPreferences } from '@shared/format/dateDisplayStore';
import type { GraphNavigationAdapter } from '@shared/graph/types';
import { fetchEntityDetails, type EntityDetails } from '../entityDetailsApi';
import { formatDetailValue, relativeAge } from '../entityDetailsFormat';
import './constellation-inspector-actions.css';

interface ConstellationInspectorDetailsProps {
  entityId: string;
  /** Changes when the item's state changes, so the details are fetched again instead of going stale. */
  version: string;
  navigation: GraphNavigationAdapter;
}

function DetailRow({ label, text, age }: { label: string; text: string; age: string | null }) {
  return (
    <>
      <dt className="constellation-inspector__details-term">{label}</dt>
      <dd className="constellation-inspector__details-value">
        {text}
        {age && <span className="constellation-inspector__details-age">({age})</span>}
      </dd>
    </>
  );
}

/** What is stored about the selected item, resolved from its base record. Each row appears only when there is a value. */
export default function ConstellationInspectorDetails({ entityId, version, navigation }: ConstellationInspectorDetailsProps) {
  const dateDisplay = useDateDisplayPreferences();
  const [details, setDetails] = useState<EntityDetails | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    let canceled = false;
    setLoading(true);
    void fetchEntityDetails(entityId, controller.signal).then((loaded) => {
      if (canceled) return;
      setDetails(loaded);
      setLoading(false);
    });
    return () => {
      canceled = true;
      controller.abort();
    };
  }, [entityId, version]);

  if (!details) {
    return loading ? <p className="constellation-inspector__details-status" role="status">Loading details...</p> : null;
  }
  const owner = details.owner_task;
  if (details.fields.length === 0 && details.attributes.length === 0 && !owner) return null;

  return (
    <>
      {details.fields.length > 0 && (
        <div className="constellation-inspector__section constellation-inspector__details" aria-label="Details">
          <h4 className="constellation-inspector__section-label">Details</h4>
          <dl className="constellation-inspector__details-list">
            {details.fields.map((field) => {
              const { text, age } = formatDetailValue(field, Date.now(), dateDisplay);
              return <DetailRow key={field.key} label={field.label} text={text} age={age} />;
            })}
          </dl>
        </div>
      )}

      {details.attributes.length > 0 && (
        <div className="constellation-inspector__section constellation-inspector__details" aria-label="Attributes">
          <h4 className="constellation-inspector__section-label">Attributes</h4>
          <dl className="constellation-inspector__details-list">
            {details.attributes.map((attribute) => (
              <DetailRow
                key={attribute.key}
                label={attribute.label}
                text={typeof attribute.value === 'boolean' ? (attribute.value ? 'Yes' : 'No') : String(attribute.value)}
                age={null}
              />
            ))}
          </dl>
        </div>
      )}

      {owner && (
        <div className="constellation-inspector__section constellation-inspector__details" aria-label="On task">
          <h4 className="constellation-inspector__section-label">On task</h4>
          <dl className="constellation-inspector__details-list">
            <dt className="constellation-inspector__details-term">Task</dt>
            <dd className="constellation-inspector__details-value">
              {navigation.openTask ? (
                <button type="button" className="shared-graph-link-btn" onClick={() => navigation.openTask?.(owner.id)}>
                  {owner.title}
                </button>
              ) : (
                owner.title
              )}
            </dd>
            <DetailRow label="Task status" text={owner.is_open ? `${owner.status || 'Open'} (open)` : owner.status || 'Finished'} age={null} />
            {owner.created_at && <DetailRow label="Task started" text={formatDetailValue({ kind: 'datetime', value: owner.created_at }, Date.now(), dateDisplay).text} age={relativeAge(owner.created_at)} />}
            {owner.last_activity_at && (
              <DetailRow label="Task last active" text={formatDetailValue({ kind: 'datetime', value: owner.last_activity_at }, Date.now(), dateDisplay).text} age={relativeAge(owner.last_activity_at)} />
            )}
          </dl>
        </div>
      )}
    </>
  );
}
