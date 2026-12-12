import NativeSymbolIcon, { type NativeSymbolName } from '@shared/icons/NativeSymbolIcon';
import { RunStageGlyph } from '../run/RunCard';

export type PreviewActionIconName =
  | 'open-file'
  | 'show-in-folder'
  | 'open-preview-window'
  | 'open-local-web-preview'
  | 'open-local-web-preview-server'
  | 'close-preview'
  | 'collapse-panel';

// Symbols that carry the icon-box proportion follow the button through this variable, so a larger button scales its icon by the same ratio. The fallback is the icon size in the standard button.
const PROPORTIONAL_ICON_STYLE = {
  width: 'var(--preview-action-icon-size, 16px)',
  height: 'var(--preview-action-icon-size, 16px)',
} as const;

/** The icon of one preview action, shared by the run panel's document preview and the detached preview window so both draw the same symbol the same way. */
export function PreviewActionIcon({ action }: { action: PreviewActionIconName }) {
  if (action === 'open-file') {
    return <RunStageGlyph stage={{ kind: 'artifact', state: 'completed' }} />;
  }
  const symbolName: NativeSymbolName = action === 'show-in-folder'
    ? 'folder'
    : action === 'open-preview-window'
      ? 'openPreview'
      : action === 'open-local-web-preview'
        ? 'openLocalWebPreview'
        : action === 'open-local-web-preview-server'
          ? 'play'
          : action === 'collapse-panel'
            ? 'sidebar'
            : 'close';
  // close-preview and collapse-panel render at 14px everywhere in the run panel (rather than NativeSymbolIcon's default size for those symbols) so they match the size of the other action icons around them. There is no spot where the larger default size is wanted.
  const isPanelControl = symbolName === 'close' || symbolName === 'sidebar';
  // The run panel sits on the right, so the shared left-panel sidebar glyph is mirrored.
  const className = symbolName === 'sidebar'
    ? 'tray-artifact-preview-symbol tray-artifact-preview-symbol--mirrored'
    : 'tray-artifact-preview-symbol';
  return (
    <NativeSymbolIcon
      name={symbolName}
      className={className}
      size={isPanelControl ? 14 : undefined}
      style={isPanelControl ? undefined : PROPORTIONAL_ICON_STYLE}
    />
  );
}

interface PreviewActionButtonProps {
  action: PreviewActionIconName;
  /** Both the accessible name and the hover title. */
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** `large` is the button in a window of its own. It keeps the standard button's colors and icon proportion. */
  size?: 'standard' | 'large';
}

/** One square icon button for opening or revealing a previewed file. */
export function PreviewActionButton({ action, label, onClick, disabled, size = 'standard' }: PreviewActionButtonProps) {
  const className = size === 'large'
    ? 'tray-artifact-preview-close tray-artifact-preview-close--large'
    : 'tray-artifact-preview-close';
  return (
    <button type="button" className={className} onClick={onClick} disabled={disabled} aria-label={label} title={label}>
      <PreviewActionIcon action={action} />
    </button>
  );
}
