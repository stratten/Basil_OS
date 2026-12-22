/** The window kinds that can continue an agent task: the standalone result window, the detached one, and the result page embedded in the Board. */
export const AGENT_TASK_WINDOW_KINDS: ReadonlySet<string> = new Set(['agentTaskResult', 'detachedAgentTaskResult']);

export interface PresenceSocket {
  readonly isConnected: boolean;
  send(message: Record<string, unknown>): void;
}

export interface PresenceWindows {
  /** Every top-level window and embedded view that is open, minimized or not. */
  listWindowIds(): string[];
  kindOf(windowId: string): string | undefined;
  /** The agent task a window shows, or an empty string when it is not known yet. */
  agentTaskIdOf(windowId: string): string;
}

/**
 * Port of `AgentTaskWindowPresenceReporter`: tells the backend which agent-task windows are open.
 *
 * While at least one is open, and "Keep model loaded while a window is open" is on, the backend does not idle-unload the local reasoning model, because the person may continue that task. The backend ties each report to the connection that sent it and forgets them when the connection drops, so every open window is announced again each time the socket connects.
 *
 * Instead of hooking each place a window opens or closes, `reconcile` compares the windows that are open now with what was announced, so it is safe to call after any window change.
 */
export class AgentTaskWindowPresenceReporter {
  /** Window id to the agent task id it was announced with, for the current connection. */
  private readonly announced = new Map<string, string>();

  constructor(
    private readonly windows: PresenceWindows,
    private readonly socket: PresenceSocket,
  ) {}

  reconcile(): void {
    // Not connected: nothing to tell. The reconnect announces every open window.
    if (!this.socket.isConnected) return;
    const open = new Map<string, string>();
    for (const windowId of this.windows.listWindowIds()) {
      const kind = this.windows.kindOf(windowId);
      if (kind && AGENT_TASK_WINDOW_KINDS.has(kind)) open.set(windowId, this.windows.agentTaskIdOf(windowId));
    }
    for (const [windowId, agentTaskId] of open) {
      if (this.announced.get(windowId) === agentTaskId) continue;
      this.announced.set(windowId, agentTaskId);
      this.send(windowId, agentTaskId, true);
    }
    for (const windowId of [...this.announced.keys()]) {
      if (open.has(windowId)) continue;
      this.announced.delete(windowId);
      this.send(windowId, '', false);
    }
  }

  /** Wire this to the socket's connection changes. A dropped connection loses the backend's holds, so what was announced is forgotten. */
  onConnectionChange(connected: boolean): void {
    this.announced.clear();
    if (connected) this.reconcile();
  }

  private send(windowId: string, agentTaskId: string, present: boolean): void {
    this.socket.send({ agent_task_action: 'window_presence', window_id: windowId, agent_task_id: agentTaskId, present });
  }
}
