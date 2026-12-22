export type ProfileEditorRequest =
  | { kind: 'memoryFile'; name: string }
  | { kind: 'skill'; slug: string }
  | { kind: 'memoryProposal'; id: string }
  | { kind: 'skillCandidate'; id: string };

const MODES: Record<ProfileEditorRequest['kind'], string> = {
  memoryFile: 'memory_file',
  skill: 'skill',
  memoryProposal: 'memory_proposal',
  skillCandidate: 'skill_candidate',
};

export function profileEditorMode(request: ProfileEditorRequest): string {
  return MODES[request.kind];
}

export function profileEditorIdentifier(request: ProfileEditorRequest): string {
  switch (request.kind) {
    case 'memoryFile':
      return request.name;
    case 'skill':
      return request.slug;
    case 'memoryProposal':
    case 'skillCandidate':
      return request.id;
  }
}

export function profileEditorWindowKey(request: ProfileEditorRequest): string {
  return `${profileEditorMode(request)}:${profileEditorIdentifier(request)}`;
}

export function profileEditorTitle(request: ProfileEditorRequest): string {
  switch (request.kind) {
    case 'memoryFile':
      return `Edit ${request.name}`;
    case 'skill':
      return 'Edit Skill';
    case 'memoryProposal':
      return 'Review Memory';
    case 'skillCandidate':
      return 'Review Skill';
  }
}

export interface ProfileEditorWindowManager {
  openOrFocus(kind: string, query?: Record<string, string>): { windowId: string; browserWindow: { setTitle(title: string): void; isDestroyed(): boolean } };
  applyVerb(windowId: string, verb: 'show' | 'close'): boolean;
  minimizeWindow(windowId: string): boolean;
  callWindowGlobal(windowId: string, globalPath: string, args: unknown[]): void;
  onPageLoaded(listener: (windowId: string) => void): () => void;
  onPresentationClosed(listener: (windowId: string) => void): () => void;
}

export interface ProfileEditorHostDeps {
  windowManager: ProfileEditorWindowManager;
  startHostFirstInit: (windowId: string, globalPath: string, build: () => unknown[]) => void;
  stopHostFirstInit: (windowId: string) => void;
  getPort: () => number;
  getTheme: () => unknown;
  getFonts: () => unknown;
  showExistingAgentTask: (agentTaskId: string) => void;
}

interface OpenEditor {
  windowId: string;
  request: ProfileEditorRequest;
  onClose: (didChange: boolean) => void;
  completed: boolean;
}

/** Port of `ProfileEditorLauncher`, `ProfileEditorWindowController`, and `ProfileEditorWebView`: one window per item; closing reports whether anything was saved. */
export class ProfileEditorHost {
  private readonly byKey = new Map<string, OpenEditor>();
  private readonly byWindow = new Map<string, OpenEditor>();

  constructor(private readonly deps: ProfileEditorHostDeps) {
    deps.windowManager.onPageLoaded((windowId) => {
      const editor = this.byWindow.get(windowId);
      if (editor) deps.startHostFirstInit(windowId, 'window.basilProfileEditor.onInit', () => [this.config(editor.request)]);
    });
    deps.windowManager.onPresentationClosed((windowId) => {
      const editor = this.byWindow.get(windowId);
      if (editor) this.finish(editor, false, false);
    });
  }

  private config(request: ProfileEditorRequest): Record<string, unknown> {
    return {
      mode: profileEditorMode(request),
      identifier: profileEditorIdentifier(request),
      apiBaseUrl: `http://127.0.0.1:${this.deps.getPort()}`,
      theme: this.deps.getTheme(),
      fonts: this.deps.getFonts(),
    };
  }

  handles(windowId: string): boolean {
    return this.byWindow.has(windowId);
  }

  open(request: ProfileEditorRequest, onClose: (didChange: boolean) => void): void {
    const key = profileEditorWindowKey(request);
    const existing = this.byKey.get(key);
    if (existing) {
      this.deps.windowManager.applyVerb(existing.windowId, 'show');
      return;
    }
    const record = this.deps.windowManager.openOrFocus('profileEditor');
    record.browserWindow.setTitle(profileEditorTitle(request));
    const editor: OpenEditor = { windowId: record.windowId, request, onClose, completed: false };
    this.byKey.set(key, editor);
    this.byWindow.set(record.windowId, editor);
  }

  handleIntent(windowId: string, body: Record<string, unknown>): boolean {
    const editor = this.byWindow.get(windowId);
    if (!editor) return false;
    switch (body.action) {
      case 'minimize':
        this.deps.windowManager.minimizeWindow(windowId);
        return true;
      case 'openSourceTask':
        if (typeof body.taskId === 'string' && body.taskId) this.deps.showExistingAgentTask(body.taskId);
        return true;
      case 'saved':
      case 'declined':
      case 'close':
        this.finish(editor, body.didChange === true, true);
        return true;
      default:
        return true;
    }
  }

  refreshAppearance(): void {
    const theme = this.deps.getTheme();
    const fonts = this.deps.getFonts();
    for (const windowId of this.byWindow.keys()) {
      this.deps.windowManager.callWindowGlobal(windowId, 'window.basilProfileEditor.onThemeChanged', [theme, fonts]);
    }
  }

  private finish(editor: OpenEditor, didChange: boolean, closeWindow: boolean): void {
    if (editor.completed) return;
    editor.completed = true;
    this.byWindow.delete(editor.windowId);
    if (this.byKey.get(profileEditorWindowKey(editor.request)) === editor) this.byKey.delete(profileEditorWindowKey(editor.request));
    this.deps.stopHostFirstInit(editor.windowId);
    editor.onClose(didChange);
    if (closeWindow) this.deps.windowManager.applyVerb(editor.windowId, 'close');
  }
}
