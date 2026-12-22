import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import './transient-popover-app.css';

export interface TransientPopoverModelItem {
  id: string;
  label: string;
  provider?: string;
  category?: 'local' | 'api' | 'custom';
}

export type TransientPopoverPayload =
  | {
      kind: 'modelPicker';
      models: TransientPopoverModelItem[];
      selectedModelId?: string;
      /** Section order; the Transcription widget lists API models first, every other picker lists local models first. */
      categoryOrder?: ReadonlyArray<'local' | 'api' | 'custom'>;
    }
  | {
      kind: 'transcriptionError';
      errorMessage: string;
      recoveryHint?: string;
      canRetry?: boolean;
    };

export interface TransientPopoverAppProps {
  payload: TransientPopoverPayload;
  onSelectModel?: (modelId: string) => void;
  onRetry?: () => void;
  onDismiss: () => void;
}

const CATEGORY_ORDER: ReadonlyArray<{ key: 'local' | 'api' | 'custom'; label: string }> = [
  { key: 'local', label: 'Local Models' },
  { key: 'api', label: 'API Models' },
  { key: 'custom', label: 'Custom Models' },
];

export function TransientPopoverApp({
  payload,
  onSelectModel,
  onRetry,
  onDismiss,
}: TransientPopoverAppProps) {
  const groupedModels = useMemo(() => {
    if (payload.kind !== 'modelPicker') return [];
    const buckets: Record<'local' | 'api' | 'custom', TransientPopoverModelItem[]> = {
      local: [],
      api: [],
      custom: [],
    };
    for (const model of payload.models) {
      const cat = model.category ?? 'api';
      buckets[cat].push(model);
    }
    const order = payload.categoryOrder
      ? payload.categoryOrder.flatMap((key) => CATEGORY_ORDER.filter((entry) => entry.key === key))
      : CATEGORY_ORDER;
    return order
      .map((entry) => ({ ...entry, items: buckets[entry.key] }))
      .filter((entry) => entry.items.length > 0);
  }, [payload]);

  const flatModels = useMemo(
    () => groupedModels.flatMap((group) => group.items),
    [groupedModels],
  );

  const [highlightIndex, setHighlightIndex] = useState(0);

  useEffect(() => {
    if (payload.kind !== 'modelPicker') return;
    const selectedIdx = flatModels.findIndex((model) => model.id === payload.selectedModelId);
    setHighlightIndex(selectedIdx >= 0 ? selectedIdx : 0);
  }, [flatModels, payload]);

  useEffect(() => {
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onDismiss();
      }
    };
    window.addEventListener('keydown', onWindowKeyDown);
    return () => window.removeEventListener('keydown', onWindowKeyDown);
  }, [onDismiss]);

  if (payload.kind === 'transcriptionError') {
    return (
      <div className="transient-popover-root transient-popover-error" role="dialog" aria-label="Transcription failed">
        <p className="transient-popover-error-title">Transcription failed</p>
        <p className="transient-popover-error-message">{payload.errorMessage}</p>
        {payload.recoveryHint && <p className="transient-popover-error-hint">{payload.recoveryHint}</p>}
        {payload.canRetry && onRetry && (
          <div className="transient-popover-footer">
            <button type="button" className="transient-popover-button transient-popover-button--primary" onClick={onRetry}>
              Retry
            </button>
          </div>
        )}
      </div>
    );
  }

  const handleListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (flatModels.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlightIndex((current) => (current + 1) % flatModels.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlightIndex((current) => (current - 1 + flatModels.length) % flatModels.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const chosen = flatModels[highlightIndex];
      if (chosen) onSelectModel?.(chosen.id);
    }
  };

  let runningIndex = 0;

  return (
    <div
      className="transient-popover-root transient-popover-root--models"
      role="listbox"
      aria-label="Choose Model"
      tabIndex={0}
      onKeyDown={handleListKeyDown}
    >
      <div className="transient-popover-model-list">
        {groupedModels.length === 0 ? (
          <p className="transient-popover-error-message">No models available.</p>
        ) : (
          groupedModels.map((group, groupIndex) => (
            <div key={group.key} className="transient-popover-group">
              {groupIndex > 0 && <hr className="transient-popover-group-divider" />}
              <div className="transient-popover-group-title">{group.label}</div>
              {group.items.map((model) => {
                const idx = runningIndex;
                runningIndex += 1;
                const isSelected = model.id === payload.selectedModelId;
                const isHighlighted = idx === highlightIndex;
                return (
                  <button
                    key={model.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`transient-popover-model-option${isSelected ? ' is-selected' : ''}${isHighlighted ? ' is-highlighted' : ''}`}
                    onMouseEnter={() => setHighlightIndex(idx)}
                    onClick={() => onSelectModel?.(model.id)}
                  >
                    <span className="transient-popover-model-check" aria-hidden="true">
                      {isSelected ? '✓' : ''}
                    </span>
                    <span className="transient-popover-model-label">{model.label}</span>
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
