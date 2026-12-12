import { closeDetachedAgentTask, openDetachedAgentTask } from '../services/bridge';
import { plainMarkdownText } from '../../../shared/text/plainMarkdownText';

interface DetachedTaskPlaceholderProps {
  rootTaskId: string;
  taskTitle?: string;
}

export const BRING_TO_FRONT_TOOLTIP = 'Bring the separate window to the front. The task stays open there.';
export const RETURN_TO_THIS_WINDOW_TOOLTIP = 'Close the separate window and show this task here again.';

export default function DetachedTaskPlaceholder({
  rootTaskId,
  taskTitle,
}: DetachedTaskPlaceholderProps) {
  const plainTaskTitle = plainMarkdownText(taskTitle);
  return (
    <div className="content-area">
      <div className="empty-state" style={{ flex: 1 }}>
        {plainTaskTitle && <span>{plainTaskTitle}</span>}
        <span>This task is open in a separate window.</span>
        <div className="detached-task-placeholder__actions">
          <button
            type="button"
            className="detached-task-btn"
            title={BRING_TO_FRONT_TOOLTIP}
            data-tooltip-instant=""
            onClick={() => openDetachedAgentTask(rootTaskId)}
          >
            Bring window to front
          </button>
          <button
            type="button"
            className="detached-task-btn"
            title={RETURN_TO_THIS_WINDOW_TOOLTIP}
            data-tooltip-instant=""
            onClick={() => closeDetachedAgentTask(rootTaskId)}
          >
            Return to this window
          </button>
        </div>
      </div>
    </div>
  );
}
