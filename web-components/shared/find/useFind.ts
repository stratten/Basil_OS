import { useCallback, useState } from 'react';

export interface FindQueryState {
  isOpen: boolean;
  query: string;
  /** Increases each time the bar is asked to open, so an already-open bar re-focuses and selects its text. */
  focusNonce: number;
  open: () => void;
  close: () => void;
  setQuery: (query: string) => void;
}

export function useFindQuery(): FindQueryState {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQueryState] = useState('');
  const [focusNonce, setFocusNonce] = useState(0);
  const open = useCallback(() => {
    setIsOpen(true);
    setFocusNonce(nonce => nonce + 1);
  }, []);
  const close = useCallback(() => {
    setIsOpen(false);
    setQueryState('');
  }, []);
  const setQuery = useCallback((next: string) => setQueryState(next), []);
  return { isOpen, query, focusNonce, open, close, setQuery };
}

export interface FindCursor {
  /** Zero-based position of the current match; 0 when there are no matches. */
  index: number;
  next: () => void;
  previous: () => void;
}

/** The current-match position. It belongs to one query: when the query changes the position is 0 again, with no effect and no extra render. */
export function useFindCursor(matchCount: number, query: string): FindCursor {
  const [cursor, setCursor] = useState({ query: '', index: 0 });
  const stored = cursor.query === query ? cursor.index : 0;
  const index = matchCount === 0 ? 0 : Math.min(stored, matchCount - 1);
  const next = useCallback(() => {
    if (matchCount === 0) return;
    setCursor({ query, index: (index + 1) % matchCount });
  }, [index, matchCount, query]);
  const previous = useCallback(() => {
    if (matchCount === 0) return;
    setCursor({ query, index: (index - 1 + matchCount) % matchCount });
  }, [index, matchCount, query]);
  return { index, next, previous };
}
