import { useEffect, useRef, useState } from 'react';
import { fetchEntityDetails, type EntityDetails } from './entityDetailsApi';

export interface UseEntityDetailsOptions {
  /** Called with every result, including null when the entity is gone or the call failed. */
  onLoaded?: (details: EntityDetails | null) => void;
}

/** Loads the details of one entity and loads them again whenever `version` changes. While a reload is in flight the previous details stay on screen, so a refresh after an edit does not blank the panel. Switching to a different entity clears them at once, so one item's details are never shown under another. */
export function useEntityDetails(entityId: string, version: string | number = 0, options: UseEntityDetailsOptions = {}) {
  const [state, setState] = useState<{ entityId: string; details: EntityDetails | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const onLoadedRef = useRef(options.onLoaded);
  onLoadedRef.current = options.onLoaded;

  useEffect(() => {
    const controller = new AbortController();
    let canceled = false;
    setLoading(true);
    void fetchEntityDetails(entityId, controller.signal).then((loaded) => {
      if (canceled) return;
      setState({ entityId, details: loaded });
      setLoading(false);
      onLoadedRef.current?.(loaded);
    });
    return () => {
      canceled = true;
      controller.abort();
    };
  }, [entityId, version]);

  const details = state && state.entityId === entityId ? state.details : null;
  return { details, loading };
}
