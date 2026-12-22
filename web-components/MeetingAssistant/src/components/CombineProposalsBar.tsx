import { MAX_COMBINED_PROPOSALS, MIN_COMBINED_PROPOSALS, type SuggestedCombination } from '../lib/combinableProposals';

interface CombineProposalsBarProps {
  selectedCount: number;
  /** The title the user has typed for the combination. Owned by the caller so it survives a visit to another tab. */
  title: string;
  onTitleChange: (title: string) => void;
  suggestions: SuggestedCombination[];
  onCombineSelected: (title: string) => void;
  onClearSelection: () => void;
  onAcceptSuggestion: (suggestion: SuggestedCombination) => void;
  onDismissSuggestion: (suggestion: SuggestedCombination) => void;
}

/** The one-click suggestions for To-Do suggestions the analysis model grouped, and the bar for combining the cards the user ticked. The bar stays in view while the user scrolls the list, so they can keep ticking cards without returning to the top. Renders nothing when there is neither. */
export default function CombineProposalsBar({
  selectedCount,
  title,
  onTitleChange,
  suggestions,
  onCombineSelected,
  onClearSelection,
  onAcceptSuggestion,
  onDismissSuggestion,
}: CombineProposalsBarProps) {
  if (selectedCount === 0 && suggestions.length === 0) return null;
  const tooFew = selectedCount < MIN_COMBINED_PROPOSALS;
  const tooMany = selectedCount > MAX_COMBINED_PROPOSALS;

  return (
    <>
      {suggestions.length > 0 && (
        <div className="meeting-combine-region">
          {suggestions.map((suggestion) => (
            <div key={suggestion.label.toLowerCase()} className="meeting-combine-suggestion" role="group" aria-label={`Suggested combination: ${suggestion.label}`}>
              <p className="meeting-combine-suggestion-text">
                <strong>{suggestion.proposalIds.length} suggestions look related</strong>
                <span>{suggestion.label}</span>
              </p>
              <div className="meeting-proposal-actions">
                <button type="button" className="meeting-proposal-action-primary" onClick={() => onAcceptSuggestion(suggestion)}>
                  Combine these {suggestion.proposalIds.length}
                </button>
                <button type="button" className="meeting-proposal-action-dismiss" onClick={() => onDismissSuggestion(suggestion)}>
                  Keep separate
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {selectedCount > 0 && (
        <form
          className="meeting-combine-bar"
          aria-label="Combine selected suggestions"
          onSubmit={(event) => {
            event.preventDefault();
            if (tooFew || tooMany) return;
            onCombineSelected(title.trim());
          }}
        >
          <span className="meeting-combine-bar-count" role="status">{selectedCount} selected</span>
          <input
            type="text"
            className="meeting-combine-title-input"
            aria-label="Title for the combined suggestion"
            placeholder="Title (optional)"
            value={title}
            maxLength={200}
            onChange={(event) => onTitleChange(event.target.value)}
          />
          <div className="meeting-proposal-actions">
            <button type="submit" className="meeting-proposal-action-primary" disabled={tooFew || tooMany}>
              Combine
            </button>
            <button type="button" className="meeting-proposal-action-secondary" onClick={onClearSelection}>Clear</button>
          </div>
          {tooFew && <span className="meeting-combine-bar-hint">Select at least {MIN_COMBINED_PROPOSALS}.</span>}
          {tooMany && <span className="meeting-combine-bar-hint">Combine up to {MAX_COMBINED_PROPOSALS} at a time.</span>}
        </form>
      )}
    </>
  );
}
