import { useCallback, useEffect, useState } from 'react';
import { queryEntityRecords } from './entityGraphApi';
import type { AttributeDefinition, EntityRecordsPage } from './types';
import './entity-records-table.css';

export const ENTITY_RECORDS_PAGE_SIZE = 50;
const MAX_ATTRIBUTE_COLUMNS = 6;
const SEARCH_DEBOUNCE_MS = 250;

export interface EntityRecordsTableProps {
  entityType: string;
  /** Singular, lowercase name used in empty and count messages, for example "client". */
  typeLabel: string;
  /** The fields defined for this type, in the order they should appear as columns. */
  attributeDefinitions: readonly AttributeDefinition[];
  /** Changing this number reloads the list, for a host that changes what the list holds, such as restoring a removed item. */
  reloadSignal?: number;
}

function formatState(value: string | null): string {
  if (!value) return 'Untracked';
  return value.replace(/_/g, ' ').replace(/^./, (first) => first.toUpperCase());
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.length === 0 ? '—' : value.map((item) => String(item)).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Lists every entity of one type with its field values. Read-only: it answers "what do I actually have of this type" next to the type's definition. */
export default function EntityRecordsTable({ entityType, typeLabel, attributeDefinitions, reloadSignal = 0 }: EntityRecordsTableProps) {
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<EntityRecordsPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    setSearchInput('');
    setSearch('');
    setOffset(0);
  }, [entityType]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setOffset(0);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let canceled = false;
    setLoading(true);
    setError(null);
    queryEntityRecords(entityType, { search, limit: ENTITY_RECORDS_PAGE_SIZE, offset })
      .then((next) => {
        if (!canceled) setPage(next);
      })
      .catch((cause: unknown) => {
        if (!canceled) setError(cause instanceof Error ? cause.message : 'Could not load these records.');
      })
      .finally(() => {
        if (!canceled) setLoading(false);
      });
    return () => {
      canceled = true;
    };
  }, [entityType, search, offset, reloadToken, reloadSignal]);

  const retry = useCallback(() => setReloadToken((token) => token + 1), []);
  const columns = attributeDefinitions.slice(0, MAX_ATTRIBUTE_COLUMNS);
  const hiddenColumnCount = Math.max(attributeDefinitions.length - columns.length, 0);
  const records = page?.records ?? [];
  const total = page?.total ?? 0;
  const first = records.length === 0 ? 0 : offset + 1;
  const last = offset + records.length;

  return (
    <div className="entity-records-table" aria-label={`${typeLabel} records`}>
      <div className="entity-records-table__toolbar">
        <input
          type="search"
          className="entity-records-table__search"
          aria-label={`Search ${typeLabel} records`}
          placeholder={`Search ${typeLabel} records...`}
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
        />
        <span className="entity-records-table__count" role="status" aria-live="polite">
          {loading ? 'Loading...' : total === 0 ? '' : `${first}–${last} of ${total}`}
        </span>
      </div>

      {error ? (
        <div className="entity-records-table__message entity-records-table__message--error" role="alert">
          <span>{error}</span>
          <button type="button" className="entity-schema-manager__btn" onClick={retry}>
            Try again
          </button>
        </div>
      ) : !loading && records.length === 0 ? (
        <p className="entity-records-table__message">
          {search ? `No ${typeLabel} records match "${search}".` : `No ${typeLabel} records yet.`}
        </p>
      ) : (
        <div className="entity-records-table__scroll">
          <table className="entity-records-table__table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">State</th>
                {columns.map((definition) => (
                  <th key={definition.id} scope="col">{definition.label || definition.key}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {records.map((record) => (
                <tr key={record.id}>
                  <th scope="row">
                    <div className="entity-records-table__name">
                      <span>{record.display_name}</span>
                      {record.waiting_on_user && <span className="entity-records-table__flag">Waiting on you</span>}
                    </div>
                  </th>
                  <td>{formatState(record.work_state)}</td>
                  {columns.map((definition) => (
                    <td key={definition.id}>{formatCell(record.attributes[definition.key])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {hiddenColumnCount > 0 && !error && (
        <p className="entity-records-table__footnote">
          {hiddenColumnCount} more {hiddenColumnCount === 1 ? 'field is' : 'fields are'} not shown as columns.
        </p>
      )}

      {!error && total > ENTITY_RECORDS_PAGE_SIZE && (
        <div className="entity-records-table__pager">
          <button
            type="button"
            className="entity-schema-manager__btn"
            disabled={loading || offset === 0}
            onClick={() => setOffset(Math.max(offset - ENTITY_RECORDS_PAGE_SIZE, 0))}
          >
            Previous
          </button>
          <button
            type="button"
            className="entity-schema-manager__btn"
            disabled={loading || !page?.hasMore}
            onClick={() => setOffset(offset + ENTITY_RECORDS_PAGE_SIZE)}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
