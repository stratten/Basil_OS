import type { WindowManager } from '../windows/windowManager';

type Surface = 'agentTasks' | 'meetings';

const SURFACES: Record<
  Surface,
  { kind: string; dataset: Record<string, string>; availabilityCallback: string }
> = {
  agentTasks: {
    kind: 'agentTaskResult',
    dataset: { agentTaskEmbedded: 'true' },
    availabilityCallback: 'window.basilBoardBridge.onBoardAgentTasksAvailabilityChanged',
  },
  meetings: {
    kind: 'meetingNotetaker',
    dataset: { meetingAssistantEmbedded: 'true' },
    availabilityCallback: 'window.basilBoardBridge.onBoardMeetingsAvailabilityChanged',
  },
};

/** `AgentTaskResultEmbeddedHost.Layout.board`: the Board owns the header and tab rail; the embedded page keeps an 8-point margin on the right and bottom. */
const TRAILING_INSET = 8;
const BOTTOM_INSET = 8;

interface BoardGeometry {
  contentLeft: number | null;
  contentTop: number | null;
}

/**
 * Port of `BasilBoardWebView`'s embedded Agents and Notetaker tabs: while a tab is mounted, its page lives inside the Board as a child view, unless the standalone window is open, which stays authoritative.
 */
export type BoardMeetingActivity = 'idle' | 'recording' | 'paused' | 'processing';

export interface BoardActivitySources {
  detachedAgentRootIds: () => string[];
  meetingActivity: () => BoardMeetingActivity;
}

export class BoardEmbeddingHost {
  private readonly geometry = new Map<string, BoardGeometry>();
  private readonly active = new Map<string, Set<Surface>>();
  private activitySources: BoardActivitySources | null = null;
  private meetingsTeardownHook: (() => void) | null = null;
  private lastPublishedActivity: string | null = null;
  /** Board pages whose Chats tab is mounted, as `isConversationSurfaceActive`. */
  private readonly conversationSurfaces = new Set<string>();

  constructor(private readonly windowManager: WindowManager) {
    windowManager.onWindowsChanged(() => {
      this.reconcileAll();
      this.publishActivity();
      for (const windowId of this.conversationSurfaces) this.emitConversationAvailability(windowId);
    });
    windowManager.onPresentationClosed((windowId) => this.conversationSurfaces.delete(windowId));
  }

  setActivitySources(sources: BoardActivitySources): void {
    this.activitySources = sources;
  }

  /** `retainMeetingSessionIfBusy`: runs just before the Notetaker tab's embedded page goes away, so a recording survives the tab switch. */
  setMeetingsTeardownHook(hook: () => void): void {
    this.meetingsTeardownHook = hook;
  }

  /** The Board page initialized: forget the coalescing key so it gets a full snapshot, as `BoardActivityPublisher.start` publishes immediately. */
  boardDidInit(windowId: string): void {
    if (windowId !== 'basilBoard') return;
    this.lastPublishedActivity = null;
    this.publishActivity();
  }

  /** Port of `BoardActivityPublisher.publishNow`: one coalesced `onBoardActivityChanged` for the main Board window, sent only when it changed. */
  publishActivity(): void {
    if (!this.windowManager.getRecord('basilBoard')) {
      this.lastPublishedActivity = null;
      return;
    }
    const visible = (kind: string) => {
      const record = this.windowManager.getRecord(kind);
      return Boolean(record && !record.browserWindow.isDestroyed() && record.browserWindow.isVisible());
    };
    const payload = {
      standaloneVisible: {
        agentTasks: visible('agentTaskResult'),
        meetings: visible('meetingNotetaker'),
        chats: visible('conversation'),
      },
      detachedAgentRootIds: [...(this.activitySources?.detachedAgentRootIds() ?? [])].sort(),
      meeting: this.activitySources?.meetingActivity() ?? 'idle',
    };
    const key = JSON.stringify(payload);
    if (key === this.lastPublishedActivity) return;
    this.lastPublishedActivity = key;
    this.windowManager.callWhenReady('basilBoard', 'window.basilBoardBridge.onBoardActivityChanged', [payload]);
  }

  /** Returns true when the Board message belongs to the embedded surfaces. */
  handleBoardIntent(windowId: string, body: Record<string, unknown>): boolean {
    switch (body.type) {
      case 'activateBoardAgentTasksSurface':
        this.activate(windowId, 'agentTasks');
        return true;
      case 'deactivateBoardAgentTasksSurface':
        this.deactivate(windowId, 'agentTasks');
        return true;
      case 'activateBoardMeetingsSurface':
        this.activate(windowId, 'meetings');
        return true;
      case 'deactivateBoardMeetingsSurface':
        this.deactivate(windowId, 'meetings');
        return true;
      case 'activateBoardConversationSurface':
        this.conversationSurfaces.add(windowId);
        this.emitConversationAvailability(windowId);
        return true;
      case 'deactivateBoardConversationSurface':
        this.conversationSurfaces.delete(windowId);
        return true;
      case 'reportBoardChromeGeometry': {
        const left = typeof body.contentLeft === 'number' ? body.contentLeft : null;
        const top = typeof body.contentTop === 'number' ? body.contentTop : null;
        if (left === null || top === null) return true;
        this.geometry.set(windowId, { contentLeft: left, contentTop: top });
        this.windowManager.setEmbeddedInsets(windowId, top, left);
        return true;
      }
      default:
        return false;
    }
  }

  /** The Board window whose embedded Notetaker is authoritative, as `MeetingPresentationCoordinator.activePresenter == .board`; null when the standalone window should be used. */
  embeddedMeetingsHostWindowId(): string | null {
    for (const [windowId, surfaces] of this.active) {
      if (surfaces.has('meetings') && this.windowManager.embeddedViewIdFor(windowId, SURFACES.meetings.kind)) return windowId;
    }
    return null;
  }

  /** `emitBoardConversationAvailability`: the Board's Chats tab steps aside while the standalone conversation window is visible. */
  private emitConversationAvailability(windowId: string): void {
    const standalone = this.windowManager.getRecord('conversation');
    const standaloneVisible = Boolean(standalone && !standalone.browserWindow.isDestroyed() && standalone.browserWindow.isVisible());
    this.windowManager.callWindowGlobal(windowId, 'window.basilBoardBridge.onBoardConversationAvailabilityChanged', [
      { availability: standaloneVisible ? 'unavailable' : 'available' },
    ]);
  }

  /** Re-evaluates every mounted surface after a standalone window opened or closed. */
  reconcileAll(): void {
    for (const [windowId, surfaces] of this.active) {
      for (const surface of surfaces) this.reconcile(windowId, surface);
    }
  }

  private activate(windowId: string, surface: Surface): void {
    let surfaces = this.active.get(windowId);
    if (!surfaces) {
      surfaces = new Set();
      this.active.set(windowId, surfaces);
    }
    surfaces.add(surface);
    this.reconcile(windowId, surface);
  }

  private deactivate(windowId: string, surface: Surface): void {
    this.active.get(windowId)?.delete(surface);
    const embeddedId = this.windowManager.embeddedViewIdFor(windowId, SURFACES[surface].kind);
    if (!embeddedId) return;
    if (surface === 'meetings') this.meetingsTeardownHook?.();
    this.windowManager.removeEmbeddedView(embeddedId);
  }

  private reconcile(windowId: string, surface: Surface): void {
    const config = SURFACES[surface];
    const standalone = this.windowManager.getRecord(config.kind);
    const standaloneAuthoritative = Boolean(
      standalone && !standalone.browserWindow.isDestroyed() && standalone.browserWindow.isVisible(),
    );
    const existing = this.windowManager.embeddedViewIdFor(windowId, config.kind);
    if (standaloneAuthoritative) {
      if (existing) this.windowManager.removeEmbeddedView(existing);
    } else if (!existing) {
      this.windowManager.embedView(windowId, config.kind, this.insetsFor(windowId), config.dataset);
    }
    this.windowManager.callWindowGlobal(windowId, config.availabilityCallback, [
      { availability: standaloneAuthoritative ? 'separate_window' : 'embedded' },
    ]);
  }

  /** `embeddedTopInset` / `embeddedLeadingInset`: the measured chrome, else 56 for the main Board and 48 / 4 for a detached tab. */
  private insetsFor(windowId: string) {
    const measured = this.geometry.get(windowId);
    const detached = Boolean(this.windowManager.getRecord(windowId)?.pendingQuery?.detachedTabId);
    return {
      top: measured?.contentTop ?? (detached ? 48 : 56),
      left: measured?.contentLeft ?? (detached ? 4 : 56),
      right: TRAILING_INSET,
      bottom: BOTTOM_INSET,
    };
  }
}
