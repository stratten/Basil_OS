import { useState, type Dispatch, type SetStateAction } from 'react';

/** What the user has done toward combining To-Do suggestions: the cards they ticked, the suggested groupings they chose to keep separate, and the title they have typed for the combination. */
export interface CombineSelectionState {
  selectedIds: string[];
  setSelectedIds: Dispatch<SetStateAction<string[]>>;
  keptSeparate: ReadonlySet<string>;
  setKeptSeparate: Dispatch<SetStateAction<ReadonlySet<string>>>;
  title: string;
  setTitle: Dispatch<SetStateAction<string>>;
}

/** Owns the combining state. Call it from a component that stays mounted while the user moves between analysis tabs (the analysis window), so the choices survive a visit to another tab and are only lost when the window closes. `resetKey` identifies the analysis being shown; the choices belong to one analysis, so they start over when it changes. */
export function useCombineSelection(resetKey: string): CombineSelectionState {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [keptSeparate, setKeptSeparate] = useState<ReadonlySet<string>>(() => new Set());
  const [title, setTitle] = useState('');
  const [seenKey, setSeenKey] = useState(resetKey);
  if (seenKey !== resetKey) {
    setSeenKey(resetKey);
    setSelectedIds([]);
    setKeptSeparate(new Set());
    setTitle('');
  }
  return { selectedIds, setSelectedIds, keptSeparate, setKeptSeparate, title, setTitle };
}
