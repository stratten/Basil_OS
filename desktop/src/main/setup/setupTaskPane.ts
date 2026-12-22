import type { BrowserWindow, WebContents } from 'electron';

export const PREFERRED_PANE_WIDTH = 520;
/** Narrowest pane the task view stays usable in (conversation column plus its follow-up box). */
export const MINIMUM_PANE_WIDTH = 360;
const FRAME_INSET = 4;
const BAR_HEIGHT = 44;
const BORDER_WIDTH = 1.5;
const BODY_INSET = 2;
const PANE_ELEMENT_ID = 'basil-setup-task-pane';

export interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** `SetupTaskPaneFrames.openingPlan`: the window grows right by the pane's width, or the pane takes what the screen leaves after the setup flow's minimum width. Null means even the narrowest pane would squeeze the setup flow, and the caller falls back to the floating task window. */
export function openingPlan(currentFrame: Frame, minimumSetupWidth: number, workArea: Frame, preferredPaneWidth = PREFERRED_PANE_WIDTH, minimumPaneWidth = MINIMUM_PANE_WIDTH): { windowFrame: Frame; paneWidth: number } | null {
  const totalWidth = Math.min(currentFrame.width + preferredPaneWidth, workArea.width);
  const paneWidth = Math.min(preferredPaneWidth, totalWidth - minimumSetupWidth);
  if (paneWidth < minimumPaneWidth) return null;
  const x = Math.min(Math.max(currentFrame.x, workArea.x), workArea.x + workArea.width - totalWidth);
  return { windowFrame: { x, y: currentFrame.y, width: totalWidth, height: currentFrame.height }, paneWidth };
}

/** `SetupTaskPaneFrames.closingFrame`: gives back the pane's width, keeps the left edge, and never goes below the window's minimum width. */
export function closingFrame(currentFrame: Frame, paneWidth: number, minimumWindowWidth: number): Frame {
  return { ...currentFrame, width: Math.max(currentFrame.width - paneWidth, minimumWindowWidth) };
}

/** The `SetupTaskPaneView` card drawn into the setup page: a white card with a blue hairline, a title bar that drags the window, and a Close button. */
export function buildPaneScript(paneWidth: number): string {
  return `(() => {
  document.getElementById(${JSON.stringify(PANE_ELEMENT_ID)})?.remove();
  const pane = document.createElement('div');
  pane.id = ${JSON.stringify(PANE_ELEMENT_ID)};
  pane.setAttribute('role', 'region');
  pane.setAttribute('aria-label', 'Task from setup');
  pane.style.cssText = 'position:fixed;top:${FRAME_INSET}px;right:${FRAME_INSET}px;bottom:${FRAME_INSET}px;width:${paneWidth}px;box-sizing:border-box;background:#ffffff;border:${BORDER_WIDTH}px solid #007aff;border-radius:16px;overflow:hidden;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,sans-serif;';
  const bar = document.createElement('div');
  bar.style.cssText = 'height:${BAR_HEIGHT}px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 12px 0 16px;box-sizing:border-box;-webkit-app-region:drag;user-select:none;';
  const title = document.createElement('span');
  title.textContent = 'Task from setup';
  title.style.cssText = 'font-size:13px;font-weight:600;color:#000000;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;';
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Close task pane';
  close.setAttribute('aria-label', 'Close task pane');
  close.style.cssText = '-webkit-app-region:no-drag;flex:none;font:inherit;font-size:11px;line-height:16px;color:#000000;background:#ffffff;border:1px solid rgba(0,0,0,0.28);border-radius:5px;padding:1px 9px;box-shadow:0 0.5px 1px rgba(0,0,0,0.15);cursor:default;';
  close.addEventListener('click', () => window.webkit?.messageHandlers?.setupAssistant?.postMessage({ name: 'closeSetupTaskPane', payload: {} }));
  bar.append(title, close);
  pane.append(bar);
  document.documentElement.append(pane);
})();`;
}

const REMOVE_PANE_SCRIPT = `document.getElementById(${JSON.stringify(PANE_ELEMENT_ID)})?.remove();`;

export interface SetupTaskPaneDeps {
  window(): BrowserWindow | null;
  contents(): WebContents | null;
  workAreaFor(frame: Frame): Frame;
  embed(insets: { top: number; left: number; right: number; bottom: number; trailingWidth: number }): string | null;
  removeEmbedded(viewId: string): void;
  setEmbeddedVisible(viewId: string, visible: boolean): void;
  setEmbeddedCornerRadius(viewId: string, radius: number): void;
  register(viewId: string, agentTaskId: string, referencePaths: string[]): void;
}

/** Port of `SetupTaskPaneController`: tasks launched from setup open in a pane to the right of the setup flow, in the same window. */
export class SetupTaskPane {
  private viewId: string | null = null;
  private paneWidth = 0;
  private collapsed = false;
  private shrinkCssKey: string | null = null;
  private baseMinSize: [number, number] | null = null;

  constructor(private readonly deps: SetupTaskPaneDeps) {}

  get isShowing(): boolean {
    return this.viewId !== null;
  }

  /** Shows the task in the pane, opening it first when it is closed. False means the pane cannot be used (collapsed, or the screen is too narrow), and the caller opens the floating task window. */
  async show(agentTaskId: string, referencePaths: string[] = []): Promise<boolean> {
    const win = this.deps.window();
    if (!win || win.isDestroyed() || this.collapsed) return false;
    if (this.viewId) {
      this.deps.register(this.viewId, agentTaskId, referencePaths);
      return true;
    }
    const [minWidth, minHeight] = win.getMinimumSize();
    const frame = win.getBounds();
    const plan = openingPlan(frame, minWidth, this.deps.workAreaFor(frame));
    if (!plan) return false;
    const viewId = this.deps.embed(this.embedInsets(plan.paneWidth));
    if (!viewId) return false;
    this.viewId = viewId;
    this.paneWidth = plan.paneWidth;
    this.baseMinSize = [minWidth, minHeight];
    this.deps.setEmbeddedCornerRadius(viewId, 16 - BODY_INSET);
    await this.applyPaneChrome();
    // Keep the user from dragging the setup flow narrower than it can lay out while the pane is open.
    win.setMinimumSize(minWidth + plan.paneWidth, minHeight);
    win.setBounds(plan.windowFrame, true);
    this.deps.register(viewId, agentTaskId, referencePaths);
    return true;
  }

  /** Closes the pane and gives its width back. The task keeps running and stays in the Agents list. */
  async hide(): Promise<void> {
    if (!this.viewId) return;
    const wasCollapsed = this.collapsed;
    await this.removePane();
    const win = this.deps.window();
    if (win && !win.isDestroyed() && this.baseMinSize) {
      win.setMinimumSize(this.baseMinSize[0], this.baseMinSize[1]);
      if (!wasCollapsed) win.setBounds(closingFrame(win.getBounds(), this.paneWidth, this.baseMinSize[0]), true);
    }
    this.paneWidth = 0;
    this.baseMinSize = null;
  }

  /** The setup window closed: stop the embedded task view without touching the window. */
  tearDown(): void {
    if (this.viewId) this.deps.removeEmbedded(this.viewId);
    this.viewId = null;
    this.shrinkCssKey = null;
    this.paneWidth = 0;
    this.baseMinSize = null;
    this.collapsed = false;
  }

  /** A collapsed setup window is a small bar, so the pane tucks away while collapsed and returns on expand. */
  async windowCollapseChanged(isCollapsed: boolean): Promise<void> {
    if (this.collapsed === isCollapsed) return;
    this.collapsed = isCollapsed;
    if (!this.viewId) return;
    this.deps.setEmbeddedVisible(this.viewId, !isCollapsed);
    if (isCollapsed) await this.removePaneChrome();
    else await this.applyPaneChrome();
  }

  /** The page reloaded and lost the injected card and narrowing, so draw them again. */
  async pageReloaded(): Promise<void> {
    this.shrinkCssKey = null;
    if (this.viewId && !this.collapsed) await this.applyPaneChrome();
  }

  private embedInsets(paneWidth: number) {
    const edge = FRAME_INSET + BODY_INSET;
    return { top: FRAME_INSET + BAR_HEIGHT, left: 0, right: edge, bottom: edge, trailingWidth: paneWidth - 2 * BODY_INSET };
  }

  private async applyPaneChrome(): Promise<void> {
    const contents = this.deps.contents();
    if (!contents || contents.isDestroyed()) return;
    await this.removePaneChrome();
    this.shrinkCssKey = await contents.insertCSS(`html { width: calc(100% - ${this.paneWidth + FRAME_INSET}px) !important; }`).catch(() => null);
    await contents.executeJavaScript(buildPaneScript(this.paneWidth), true).catch(() => undefined);
  }

  private async removePaneChrome(): Promise<void> {
    const contents = this.deps.contents();
    if (!contents || contents.isDestroyed()) return;
    if (this.shrinkCssKey) await contents.removeInsertedCSS(this.shrinkCssKey).catch(() => undefined);
    this.shrinkCssKey = null;
    await contents.executeJavaScript(REMOVE_PANE_SCRIPT, true).catch(() => undefined);
  }

  private async removePane(): Promise<void> {
    const viewId = this.viewId;
    this.viewId = null;
    if (viewId) this.deps.removeEmbedded(viewId);
    await this.removePaneChrome();
  }
}
