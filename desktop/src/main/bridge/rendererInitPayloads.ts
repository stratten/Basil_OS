import type { BasilFontPayload, BasilThemePayload } from '../appearance/themeCoordinator';

type PendingQuery = Record<string, string> | undefined;

interface Appearance {
  theme: BasilThemePayload;
  fonts: BasilFontPayload;
}

/** `BasilBoardWebView.sendInit`: the board, To-Dos, Pensieve, and conversation windows share one bridge and differ only in their presentation fields. */
export function boardInitPayload(port: number, appearance: Appearance, windowKind: string | undefined, pendingQuery: PendingQuery): Record<string, unknown> {
  return {
    apiBaseUrl: `http://127.0.0.1:${port}`,
    theme: appearance.theme,
    fonts: appearance.fonts,
    ...(windowKind === 'conversation' ? { conversationPresentation: 'global' } : {}),
    ...(pendingQuery?.conversationId ? { initialConversationId: pendingQuery.conversationId, conversationPresentation: 'thread' } : {}),
    ...(pendingQuery?.detachedTabId ? { detachedTabId: pendingQuery.detachedTabId } : {}),
  };
}

export interface AgentTaskInitContext {
  port: number;
  appearance: Appearance;
  pendingQuery: PendingQuery;
  windowId: string;
  embedded: boolean;
  pinned: boolean | null;
  taskChainExpansion: unknown;
  detachedRootTaskId: string | null;
  standaloneFields: Record<string, unknown> | null;
}

/** Same fields as `AgentTaskResultWebView.sendInit(port:)`; the page does not start without `wsUrl`. */
export function agentTaskInitPayload(ctx: AgentTaskInitContext): Record<string, unknown> {
  const taskId = ctx.pendingQuery?.task_id;
  return {
    wsUrl: `ws://127.0.0.1:${ctx.port}/ws`,
    port: ctx.port,
    theme: ctx.appearance.theme,
    fonts: ctx.appearance.fonts,
    initiallyProcessing: ctx.pendingQuery?.initially_processing === 'true',
    // The Board's embedded tab opens with its task list; the setup pane and a detached window do not; the standalone window says per request.
    initialSidebarExpanded: ctx.embedded && !ctx.windowId.endsWith('@setupAssistant'),
    taskChainExpansion: ctx.taskChainExpansion,
    embedded: ctx.embedded,
    ...(taskId ? { initialAgentTaskId: taskId } : {}),
    ...(ctx.detachedRootTaskId ? { detachedRootTaskId: ctx.detachedRootTaskId } : {}),
    ...(ctx.pinned !== null ? { pinned: ctx.pinned } : {}),
    ...(ctx.standaloneFields ?? {}),
  };
}

/** `AgentTaskFilePreviewWindowController`'s init for the file it is showing. */
export function filePreviewInitPayload(port: number, appearance: Appearance, request: { path: string; agentTaskId?: string; rootTaskId?: string } | null): Record<string, unknown> {
  return {
    path: request?.path ?? '',
    port,
    theme: appearance.theme,
    fonts: appearance.fonts,
    ...(request?.agentTaskId ? { agentTaskId: request.agentTaskId } : {}),
    ...(request?.rootTaskId ? { rootTaskId: request.rootTaskId } : {}),
  };
}
