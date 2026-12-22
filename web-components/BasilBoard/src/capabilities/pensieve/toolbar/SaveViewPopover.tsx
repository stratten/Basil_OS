import { useEffect, useRef, useState, type RefObject } from 'react';
import { AnchoredPopoverModal } from '@shared/popover/AnchoredPopoverModal';
import TokenizedSelect, { type TokenizedSelectOption } from '@shared/inputs/TokenizedSelect';
import { Switch } from '@shared/inputs/Switch';
import '@shared/inputs/switch.css';
import {
  deleteSavedGraphView,
  saveGraphView,
  type GraphViewSpec,
  type SavedGraphView,
} from '../pensieveApi';

type RefreshKind = 'none' | 'local_derived';

const SAVE_VIEW_REFRESH_OPTIONS: readonly TokenizedSelectOption<RefreshKind>[] = [
  { value: 'none', label: 'Live local query' },
  { value: 'local_derived', label: 'Local derived' },
];

interface SaveViewPopoverProps {
  isOpen: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  /** The saved view being shown, if any; switches the popover to update/delete mode. */
  activeSavedView: SavedGraphView | null;
  /** Name prefilled each time the popover opens when no saved view is active. */
  defaultName: string;
  /** Spec captured at save time, so the latest filters and layout are stored. */
  getSpecToSave: () => GraphViewSpec;
  onClose: () => void;
  onSaved: (saved: SavedGraphView, mode: 'new' | 'update') => Promise<void>;
  onDeleted: (removedName: string) => Promise<void>;
}

export default function SaveViewPopover({
  isOpen,
  anchorRef,
  activeSavedView,
  defaultName,
  getSpecToSave,
  onClose,
  onSaved,
  onDeleted,
}: SaveViewPopoverProps) {
  const [name, setName] = useState<string>('');
  const [pinned, setPinned] = useState<boolean>(true);
  const [refreshKind, setRefreshKind] = useState<RefreshKind>('none');
  const [staleHours, setStaleHours] = useState<string>('24');
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const openDefaultsRef = useRef({ activeSavedView, defaultName });
  openDefaultsRef.current = { activeSavedView, defaultName };

  // Reset the form from the active view each time the popover opens, not on every parent render.
  useEffect(() => {
    if (!isOpen) return;
    const { activeSavedView: current, defaultName: fallbackName } = openDefaultsRef.current;
    setName((current?.name || fallbackName).trim());
    setPinned(current?.pinned ?? true);
    setRefreshKind(current?.refresh_kind === 'local_derived' ? 'local_derived' : 'none');
    setStaleHours(String(current?.stale_after_hours ?? 24));
    setError(null);
  }, [isOpen]);

  const handleSave = async (mode: 'new' | 'update') => {
    const cleanName = name.trim();
    if (!cleanName) {
      setError('Enter a name for this view.');
      return;
    }
    const parsedHours = Number.parseInt(staleHours, 10);
    const staleAfterHours = Number.isFinite(parsedHours) && parsedHours > 0 ? Math.min(parsedHours, 720) : 24;
    setBusy(true);
    setError(null);
    try {
      const specToSave: GraphViewSpec = { ...getSpecToSave(), title: cleanName };
      delete specToSave.saved_view_id;
      const saved = await saveGraphView({
        ...(mode === 'update' && activeSavedView ? { view_id: activeSavedView.id } : {}),
        name: cleanName,
        spec: specToSave,
        pinned,
        refresh_kind: refreshKind,
        stale_after_hours: staleAfterHours,
      });
      await onSaved(saved, mode);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save view.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!activeSavedView) return;
    setBusy(true);
    setError(null);
    try {
      await deleteSavedGraphView(activeSavedView.id);
      await onDeleted(activeSavedView.name);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not delete view.');
    } finally {
      setBusy(false);
    }
  };

  const primaryMode = activeSavedView ? 'update' : 'new';

  return (
    <AnchoredPopoverModal
      isOpen={isOpen}
      anchorRef={anchorRef}
      title={activeSavedView ? 'Manage saved view' : 'Save current view'}
      subtitle="Store filters, layout, and rendering rules as a reusable Pensieve view."
      preferredPlacement="below"
      width={360}
      onClose={onClose}
      footer={
        <div className="pensieve-save-popover__footer">
          {activeSavedView ? (
            <button
              type="button"
              className="pensieve-btn pensieve-btn--danger"
              disabled={busy}
              onClick={() => void handleDelete()}
            >
              Delete view
            </button>
          ) : <span />}
          <div className="pensieve-save-popover__footer-right">
            {activeSavedView && (
              <button
                type="button"
                className="pensieve-btn"
                disabled={busy}
                onClick={() => void handleSave('new')}
              >
                Save as new
              </button>
            )}
            <button
              type="button"
              className="pensieve-btn pensieve-btn--active"
              disabled={busy}
              onClick={() => void handleSave(primaryMode)}
            >
              {busy ? 'Saving...' : activeSavedView ? 'Update view' : 'Save view'}
            </button>
          </div>
        </div>
      }
    >
      <div className="pensieve-save-popover__form">
        <label className="pensieve-save-popover__field">
          <span className="pensieve-save-popover__label">View name</span>
          <input
            type="text"
            className="pensieve-steer-input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Name this view"
            autoFocus
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !busy) {
                event.preventDefault();
                void handleSave(primaryMode);
              }
            }}
          />
        </label>

        <div className="pensieve-save-popover__row">
          <Switch
            id="pensieve-save-pinned"
            checked={pinned}
            onChange={setPinned}
            label="Pinned in Pensieve bar"
            disabled={busy}
          />
        </div>

        <div className="pensieve-save-popover__field">
          <span className="pensieve-save-popover__label">Refresh mode</span>
          <TokenizedSelect
            value={refreshKind}
            options={SAVE_VIEW_REFRESH_OPTIONS}
            onValueChange={setRefreshKind}
            ariaLabel="Refresh mode"
            disabled={busy}
          />
        </div>

        {refreshKind === 'local_derived' && (
          <label className="pensieve-save-popover__field">
            <span className="pensieve-save-popover__label">Stale after (hours)</span>
            <input
              type="number"
              min={1}
              max={720}
              className="pensieve-steer-input"
              value={staleHours}
              onChange={(event) => setStaleHours(event.target.value)}
              disabled={busy}
            />
          </label>
        )}

        {error && (
          <p className="pensieve-error" role="alert">{error}</p>
        )}
      </div>
    </AnchoredPopoverModal>
  );
}
