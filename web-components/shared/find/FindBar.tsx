import { useEffect, useRef, type KeyboardEvent } from 'react';
import './find-bar.css';

export interface FindBarProps {
  query: string;
  onQueryChange: (query: string) => void;
  matchCount: number;
  /** Zero-based position of the current match. */
  index: number;
  /** Changing this re-focuses the input and selects its text. */
  focusNonce: number;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
  placeholder?: string;
  label?: string;
}

export function FindBar({ query, onQueryChange, matchCount, index, focusNonce, onNext, onPrevious, onClose, placeholder = 'Find...', label = 'Find' }: FindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [focusNonce]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.shiftKey) onPrevious();
      else onNext();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  const hasQuery = query.trim().length > 0;
  return (
    <div className="basil-find-bar" role="search" aria-label={label} data-find-ignore="">
      <SearchGlyph />
      <input
        ref={inputRef}
        type="text"
        placeholder={placeholder}
        aria-label={label}
        value={query}
        onChange={event => onQueryChange(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      {hasQuery && (
        <span className="basil-find-bar__count">{matchCount === 0 ? 'No results' : `${Math.min(index, matchCount - 1) + 1} of ${matchCount}`}</span>
      )}
      <span className="basil-find-bar__divider" />
      <button type="button" onClick={onPrevious} disabled={matchCount === 0} aria-label="Previous match"><ChevronGlyph direction="up" /></button>
      <button type="button" onClick={onNext} disabled={matchCount === 0} aria-label="Next match"><ChevronGlyph direction="down" /></button>
      <button type="button" onClick={onClose} aria-label="Close search"><CloseGlyph /></button>
    </div>
  );
}

function SearchGlyph() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><circle cx="6.8" cy="6.8" r="4.2" /><path d="m10 10 3.2 3.2" strokeLinecap="round" /></svg>;
}

function ChevronGlyph({ direction }: { direction: 'up' | 'down' }) {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d={direction === 'up' ? 'm4 10 4-4 4 4' : 'm4 6 4 4 4-4'} strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function CloseGlyph() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" strokeLinecap="round" /></svg>;
}
