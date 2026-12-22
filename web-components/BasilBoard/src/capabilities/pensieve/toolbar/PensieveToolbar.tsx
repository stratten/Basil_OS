import { useMemo, useRef, useState, type MutableRefObject } from 'react';
import { AnchoredPopoverModal } from '@shared/popover/AnchoredPopoverModal';
import TokenizedSelect, { type TokenizedSelectOption } from '@shared/inputs/TokenizedSelect';
import type { HistoricalRelinkProgress } from '@shared/graph/types';
import type { PensieveLayoutMode, LensViewOption } from '../pensieveViews';
import { LayoutGlyph } from './LayoutGlyphs';
import './view-header.css';

interface PensieveToolbarProps {
  viewOptions: LensViewOption[];
  activeViewId: string;
  onSelectView: (viewId: string) => void;
  layoutMode: PensieveLayoutMode;
  onLayoutModeChange: (mode: PensieveLayoutMode) => void;
  saveViewAnchorRef: MutableRefObject<HTMLButtonElement | null>;
  savePopoverOpen: boolean;
  onToggleSavePopover: () => void;
  activeSavedViewName: string | null;
  schemaModalOpen: boolean;
  onOpenSchemaModal: () => void;
  relinkProgress: HistoricalRelinkProgress | null;
  onStartBackfillLinks: () => void;
  onCancelBackfillLinks: () => void;
  showSpec: boolean;
  onToggleSpec: () => void;
}

const LAYOUT_OPTIONS: ReadonlyArray<{ mode: PensieveLayoutMode; label: string }> = [
  { mode: 'grouped_cards', label: 'Grouped Cards' },
  { mode: 'table', label: 'Table' },
  { mode: 'constellation', label: 'Constellation' },
];

const SAVED_VIEW_PREFIX = 'saved:';

export default function PensieveToolbar({
  viewOptions,
  activeViewId,
  onSelectView,
  layoutMode,
  onLayoutModeChange,
  saveViewAnchorRef,
  savePopoverOpen,
  onToggleSavePopover,
  activeSavedViewName,
  schemaModalOpen,
  onOpenSchemaModal,
  relinkProgress,
  onStartBackfillLinks,
  onCancelBackfillLinks,
  showSpec,
  onToggleSpec,
}: PensieveToolbarProps) {
  const moreAnchorRef = useRef<HTMLButtonElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  const viewSelectOptions = useMemo<TokenizedSelectOption<string>[]>(
    () => viewOptions.map((view) => ({
      value: view.id,
      label: view.label,
      group: view.id.startsWith(SAVED_VIEW_PREFIX) ? 'Saved views' : 'Built-in views',
    })),
    [viewOptions],
  );

  const runFromMenu = (action: () => void) => {
    setMoreOpen(false);
    action();
  };

  return (
    <div className="pensieve-toolbar">
      <div className="pensieve-view-picker">
        <span className="pensieve-view-picker__label">View</span>
        <TokenizedSelect
          ariaLabel="View"
          className="pensieve-view-picker__select"
          menuClassName="pensieve-view-picker__menu"
          value={activeViewId}
          options={viewSelectOptions}
          onValueChange={onSelectView}
          title="Switch between the built-in views and the views you saved"
        />
        <button
          ref={saveViewAnchorRef}
          type="button"
          className={`pensieve-btn${savePopoverOpen ? ' pensieve-btn--active' : ''}`}
          aria-expanded={savePopoverOpen}
          aria-haspopup="dialog"
          onClick={onToggleSavePopover}
          title={activeSavedViewName ? `Manage or update "${activeSavedViewName}"` : 'Save the current Pensieve view'}
        >
          Save view
        </button>
      </div>
      <div className="pensieve-controls" role="group" aria-label="Display options">
        <div className="pensieve-segmented" role="group" aria-label="Layout mode">
          {LAYOUT_OPTIONS.map(({ mode, label }) => (
            <button
              key={mode}
              type="button"
              className={`pensieve-seg-btn pensieve-seg-btn--icon${layoutMode === mode ? ' pensieve-seg-btn--active' : ''}`}
              aria-pressed={layoutMode === mode}
              aria-label={label}
              title={label}
              onClick={() => onLayoutModeChange(mode)}
            >
              <LayoutGlyph mode={mode} />
            </button>
          ))}
        </div>
        {relinkProgress?.active && (
          <button
            type="button"
            className="pensieve-btn pensieve-btn--subtle pensieve-btn--active"
            onClick={onCancelBackfillLinks}
            title="Cancel historical Zettel graph link backfill"
          >
            Linking {relinkProgress.processed}/{relinkProgress.total} (Cancel)
          </button>
        )}
        <button
          ref={moreAnchorRef}
          type="button"
          className={`pensieve-btn pensieve-btn--quiet${moreOpen || schemaModalOpen || showSpec ? ' pensieve-btn--active' : ''}`}
          aria-expanded={moreOpen}
          aria-haspopup="dialog"
          onClick={() => setMoreOpen((open) => !open)}
          title="Types and fields, link backfill, and the view's spec"
        >
          More
        </button>
      </div>

      <AnchoredPopoverModal
        isOpen={moreOpen}
        anchorRef={moreAnchorRef}
        title="More"
        preferredPlacement="below"
        width={300}
        onClose={() => setMoreOpen(false)}
      >
        <div className="pensieve-more-menu">
          <button
            type="button"
            className="pensieve-more-menu__item"
            onClick={() => runFromMenu(onOpenSchemaModal)}
          >
            <span className="pensieve-more-menu__title">Types &amp; Fields</span>
            <span className="pensieve-more-menu__hint">Manage custom entity types, fields, and scoped local sweeps.</span>
          </button>
          <button
            type="button"
            className="pensieve-more-menu__item"
            disabled={Boolean(relinkProgress?.active)}
            onClick={() => runFromMenu(onStartBackfillLinks)}
          >
            <span className="pensieve-more-menu__title">Backfill links</span>
            <span className="pensieve-more-menu__hint">Run Zettel graph linking on past finalized history entries.</span>
          </button>
          <button
            type="button"
            className="pensieve-more-menu__item"
            aria-pressed={showSpec}
            onClick={() => runFromMenu(onToggleSpec)}
          >
            <span className="pensieve-more-menu__title">{showSpec ? 'Hide Spec JSON' : 'Inspect Spec JSON'}</span>
            <span className="pensieve-more-menu__hint">The exact query and rendering rules behind this view.</span>
          </button>
        </div>
      </AnchoredPopoverModal>
    </div>
  );
}
