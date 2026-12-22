import { BOARD_PAGE_KINDS } from '../board/basilBoardHost';

export interface FileDropDispatcherDeps {
  windowKind(windowId: string): string | undefined;
  /** The armed Board text box's callback, cleared by the drop, as `armedFileDropTarget` is. */
  takeBoardDropCallback(windowId: string): string | undefined;
  addCaptureReferencePaths(windowId: string, paths: string[]): boolean;
  addFollowUpCapturePaths(windowId: string, paths: string[]): boolean;
  callWindowGlobal(windowId: string, globalPath: string, args: unknown[]): void;
}

const AGENT_TASK_RESULT_KINDS = new Set(['agentTaskResult', 'detachedAgentTaskResult']);
const MEETING_ASSISTANT_KINDS = new Set(['meetingNotetaker', 'meetingCompanion', 'meetingAnalysis']);

/**
 * Port of each host's `FirstClickWebView.onFilesDropped`: the absolute paths of files dropped on a page go to whatever that page attaches them to. Returns false when the window takes no file drops.
 */
export function dispatchDroppedFiles(windowId: string, rawPaths: unknown, deps: FileDropDispatcherDeps): boolean {
  const paths = Array.isArray(rawPaths) ? rawPaths.filter((value): value is string => typeof value === 'string' && value.length > 0) : [];
  if (paths.length === 0) return false;
  const kind = deps.windowKind(windowId) ?? '';
  if (BOARD_PAGE_KINDS.has(kind)) {
    const callback = deps.takeBoardDropCallback(windowId);
    if (!callback) {
      // eslint-disable-next-line no-console
      console.warn('[BasilBoard] Ignored file drop without an armed composer target');
      return false;
    }
    deps.callWindowGlobal(windowId, `window.basilBoardBridge.${callback}`, [{ paths }]);
    return true;
  }
  if (kind === 'agentTaskCapture') return deps.addCaptureReferencePaths(windowId, paths);
  if (AGENT_TASK_RESULT_KINDS.has(kind)) {
    // `deliverDroppedFiles`: a running follow-up recording gets first refusal.
    if (deps.addFollowUpCapturePaths(windowId, paths)) return true;
    deps.callWindowGlobal(windowId, 'window.basilAgentTask.onFilesPicked', [paths]);
    return true;
  }
  if (MEETING_ASSISTANT_KINDS.has(kind)) {
    deps.callWindowGlobal(windowId, 'window.basilMeetingAssistant.onFilesDropped', [{ paths, source: 'drop' }]);
    return true;
  }
  return false;
}
