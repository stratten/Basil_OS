import { useMemo, type MutableRefObject } from 'react';
import IconButton from '@shared/controls/IconButton';
import TokenizedSelect, { type TokenizedSelectOption } from '@shared/inputs/TokenizedSelect';
import type { HistoricalRelinkProgress } from '@shared/graph/types';
import type { PensieveLayoutMode, LensViewOption } from '../pensieveViews';
import { LayoutGlyph } from './LayoutGlyphs';
import { BackfillLinksGlyph, SpecJsonGlyph, TypesAndFieldsGlyph } from './ToolbarGlyphs';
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
  const viewSelectOptions = useMemo<TokenizedSelectOption<string>[]>(
    () => viewOptions.map((view) => ({
      value: view.id,
      label: view.label,
      group: view.id.startsWith(SAVED_VIEW_PREFIX) ? 'Saved views' : 'Built-in views',
    })),
    [viewOptions],
  );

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
      </div>
      <div className="pensieve-controls" role="group" aria-label="View tools">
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
        <IconButton
          ariaLabel="Types and fields"
          tooltip="Types and fields: manage custom entity types, fields, and scoped local sweeps."
          active={schemaModalOpen}
          aria-haspopup="dialog"
          onClick={onOpenSchemaModal}
        >
          <TypesAndFieldsGlyph />
        </IconButton>
        <IconButton
          ariaLabel="Backfill links"
          tooltip="Backfill links: run Zettel graph linking on past finalized history entries."
          disabled={Boolean(relinkProgress?.active)}
          onClick={onStartBackfillLinks}
        >
          <BackfillLinksGlyph />
        </IconButton>
        <IconButton
          ariaLabel={showSpec ? 'Hide spec JSON' : 'Inspect spec JSON'}
          tooltip={showSpec ? 'Hide spec JSON: the exact query and rendering rules behind this view.' : 'Inspect spec JSON: the exact query and rendering rules behind this view.'}
          active={showSpec}
          onClick={onToggleSpec}
        >
          <SpecJsonGlyph />
        </IconButton>
      </div>
    </div>
  );
}
