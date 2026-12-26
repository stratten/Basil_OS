import { useRef } from 'react';
import { requestFollowUpLineAdded, requestFollowUpLineRemoved, useFollowUpDraft } from '../../store/followUpPrefillStore';
import { useChecklistItemIndex } from '../../store/checklistStore';
import { resolveChecklistItemRefsInText } from '../checklist/resolveChecklistItemRefs';
import { hasDraftLine } from './followUpDraftLines';
import { useSuggestionsFloating } from './useSuggestionsFloating';

interface SuggestedFollowUpsProps {
  /** Chain root the follow-up box belongs to. */
  taskKey: string;
  suggestions: readonly string[] | undefined;
}

/** Offers the verifier's suggested next requests. A checklist item id in a suggestion is shown as the item's shortened title and the whole line stays on one row, with the full text on hover; the line put in the follow-up box keeps the id as written. Each chip toggles its own line in the follow-up box, so several can be combined and edited before anything is sent. A chip shows as picked while its line is in the box, so deleting the line by hand unpicks it. */
export function SuggestedFollowUps({ taskKey, suggestions }: SuggestedFollowUpsProps) {
  const draft = useFollowUpDraft(taskKey);
  const itemIndex = useChecklistItemIndex();
  const restingMarkerRef = useRef<HTMLDivElement>(null);
  const floating = useSuggestionsFloating(restingMarkerRef, Boolean(suggestions && suggestions.length > 0));
  if (!suggestions || suggestions.length === 0) return null;
  return (
    <>
    <div className={`suggested-follow-ups${floating ? ' suggested-follow-ups--floating' : ''}`} role="group" aria-label="Suggested follow-ups" data-testid="suggested-follow-ups">
      {suggestions.map(text => {
        const picked = hasDraftLine(draft, text);
        const shown = resolveChecklistItemRefsInText(text, itemIndex);
        const hint = picked
          ? 'Remove this from the follow-up box'
          : 'Add this to the follow-up box. Pick several to combine them, and edit before sending';
        return (
          <button
            key={text}
            type="button"
            className={`suggested-follow-up-chip${picked ? ' suggested-follow-up-chip--picked' : ''}`}
            aria-pressed={picked}
            title={shown === text ? hint : `${hint}: ${text}`}
            onClick={() => (picked ? requestFollowUpLineRemoved(taskKey, text) : requestFollowUpLineAdded(taskKey, text))}
          >
            <span className="suggested-follow-up-check" aria-hidden="true">✓</span>
            <span className="suggested-follow-up-text">{shown}</span>
          </button>
        );
      })}
    </div>
    <div ref={restingMarkerRef} className="suggested-follow-ups-resting-marker" aria-hidden="true" />
    </>
  );
}
