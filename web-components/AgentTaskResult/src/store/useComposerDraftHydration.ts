import { useEffect, useRef } from 'react';
import {
  hydrateComposerDrafts,
  loadComposerDraft,
  subscribeComposerDraftHydrated,
  type ComposerDraft,
  type ComposerDraftKind,
} from './composerDraftStore';

/**
 * Asks the backend for the chain's saved drafts when a box appears, and hands the box the one for its own kind if it arrives after the box is already showing. The box decides whether to take it: a box the reader has already typed into keeps what is there.
 *
 * A draft that was already in this page when the box mounted is put back by the box itself before its first paint, so `adopt` is only called for drafts that arrive later.
 */
export function useComposerDraftHydration(
  kind: ComposerDraftKind,
  taskKey: string,
  adopt: (draft: ComposerDraft) => void,
): void {
  const adoptRef = useRef(adopt);
  adoptRef.current = adopt;
  useEffect(() => {
    const unsubscribe = subscribeComposerDraftHydrated((hydratedKind, hydratedKey) => {
      if (hydratedKind !== kind || hydratedKey !== taskKey) return;
      const draft = loadComposerDraft(kind, taskKey);
      if (draft) adoptRef.current(draft);
    });
    void hydrateComposerDrafts(taskKey);
    return unsubscribe;
  }, [kind, taskKey]);
}
