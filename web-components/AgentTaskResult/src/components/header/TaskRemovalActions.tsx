import { ArchiveCircleIcon, DeleteCircleIcon } from '../../../../shared/windowChrome/CircleControlIcons';
import '../../../../shared/windowChrome/pause-action.css';
import '../../../../shared/windowChrome/stop-action.css';

interface Props {
  onArchive: () => void;
  onDelete: () => void;
  /** An archive or a delete is in flight, so both buttons wait. */
  busy?: boolean;
}

/**
 * Archive and Delete for a task that is not running, in the same 24px round buttons as Pause and Stop. A task that is running has Pause and Stop in this place instead, so the two pairs never share the header.
 * Archive is the quiet one and keeps the task in the Archived list; Delete is drawn in the error color and always asks first.
 */
export function TaskRemovalActions({ onArchive, onDelete, busy = false }: Props) {
  return (
    <>
      <button
        type="button"
        className="basil-pause-action"
        onClick={onArchive}
        disabled={busy}
        title="Archive this task and its follow-ups. You can bring it back from Archived."
        aria-label="Archive task"
      >
        <ArchiveCircleIcon />
      </button>
      <button
        type="button"
        className="basil-stop-action basil-stop-action--icon"
        onClick={onDelete}
        disabled={busy}
        title="Delete this task and its follow-ups for good"
        aria-label="Delete task"
      >
        <DeleteCircleIcon />
      </button>
    </>
  );
}
