import { useCallback, useMemo, type Dispatch, type SetStateAction } from 'react';
import { omitHiddenTypes, renderedEntityTypes } from './contextTypes';
import type { GraphViewResult } from './pensieveApi';
import type { ViewExtras } from './viewExtras';

export interface TypeVisibilityMenuProps {
  /** Every type the loaded result draws, including types the view does not list. */
  renderedTypes: string[];
  /** Rendered types the user switched off. */
  hiddenContextTypes: string[];
  onHiddenContextTypesChange: (types: string[]) => void;
}

/** Applies the "Also shown for context" choices from the Types menu. A type is hidden only while the view does not list it, so choosing it into the view brings it back. The menu is given the types of the unfiltered result, so a hidden type stays in the menu where it can be switched back on. */
export function useTypeVisibility(
  rawResult: GraphViewResult | null,
  viewTypes: readonly string[],
  viewExtras: ViewExtras,
  setViewExtras: Dispatch<SetStateAction<ViewExtras>>,
): { result: GraphViewResult | null; menu: TypeVisibilityMenuProps } {
  const hiddenKey = viewExtras.hiddenContextTypes.join('\u0000');
  const viewKey = viewTypes.join('\u0000');
  const effectiveHidden = useMemo(
    () => viewExtras.hiddenContextTypes.filter((type) => !viewTypes.includes(type)),
    // The arrays are rebuilt on every render, so the memo is keyed on their contents.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hiddenKey, viewKey],
  );
  const result = useMemo(() => (rawResult ? omitHiddenTypes(rawResult, effectiveHidden) : null), [rawResult, effectiveHidden]);
  const renderedTypes = useMemo(() => renderedEntityTypes(rawResult), [rawResult]);
  const onHiddenContextTypesChange = useCallback(
    (types: string[]) => setViewExtras((current) => ({ ...current, hiddenContextTypes: types })),
    [setViewExtras],
  );
  return { result, menu: { renderedTypes, hiddenContextTypes: effectiveHidden, onHiddenContextTypesChange } };
}
