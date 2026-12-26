import { useCallback, useEffect, useRef, useState } from 'react';
import { listAttributeDefinitions } from './entityGraphApi';
import type { AttributeDefinition } from './types';

export interface AttributeDefinitionsState {
  definitions: AttributeDefinition[];
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/** The fields that apply to one entity type: the global fields plus those scoped to the type. Nothing is requested until the type is known, because asking without one returns every type's fields. */
export function useAttributeDefinitions(entityType: string | null | undefined): AttributeDefinitionsState {
  const [definitions, setDefinitions] = useState<AttributeDefinition[]>([]);
  const [loading, setLoading] = useState(Boolean(entityType));
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const latestRequest = useRef(0);

  useEffect(() => {
    if (!entityType) {
      setDefinitions([]);
      setLoading(false);
      return;
    }
    const request = ++latestRequest.current;
    setLoading(true);
    setError(null);
    listAttributeDefinitions(entityType)
      .then((next) => {
        if (request !== latestRequest.current) return;
        setDefinitions(next);
      })
      .catch((err: unknown) => {
        if (request !== latestRequest.current) return;
        setDefinitions([]);
        setError(err instanceof Error ? err.message : 'Could not load the fields.');
      })
      .finally(() => {
        if (request === latestRequest.current) setLoading(false);
      });
  }, [entityType, version]);

  const reload = useCallback(() => setVersion((current) => current + 1), []);
  return { definitions, loading, error, reload };
}
