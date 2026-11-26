import * as api from '../services/api';
import {
  COMPOSER_DRAFT_KINDS,
  configureComposerDraftPersistence,
  type ComposerDraft,
  type ComposerDraftPersistence,
} from './composerDraftStore';

/** A draft the backend will never take: the task is gone, or the draft is refused outright. Trying again cannot help. */
function isRefusedForGood(error: unknown): boolean {
  return error instanceof Error && /\((404|422)\)\s*$/.test(error.message);
}

/** Saves drafts on the chain's root task in the backend, which is what every window of the app reads. */
export const backendComposerDraftPersistence: ComposerDraftPersistence = {
  async load(taskKey) {
    const { drafts } = await api.getComposerDrafts(taskKey);
    const loaded: Partial<Record<(typeof COMPOSER_DRAFT_KINDS)[number], ComposerDraft>> = {};
    for (const kind of COMPOSER_DRAFT_KINDS) {
      const saved = drafts[kind];
      if (saved) loaded[kind] = { html: saved.html, referencePaths: [...saved.reference_paths] };
    }
    return loaded;
  },
  async save(kind, taskKey, draft) {
    try {
      await api.putComposerDraft(taskKey, kind, { html: draft.html, reference_paths: draft.referencePaths });
      return 'saved';
    } catch (error) {
      if (isRefusedForGood(error)) return 'gone';
      throw error;
    }
  },
};

/** Start keeping drafts on the backend. Called once when the page starts. */
export function startComposerDraftPersistence(): void {
  configureComposerDraftPersistence(backendComposerDraftPersistence);
}
