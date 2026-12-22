/**
 * Port of `StartupLoadingViewModel.complete` / `markDrawnIn`: once startup is done the splash closes, but never before it has finished drawing in and stayed up for `minimumVisibleMs`, so a fast backend does not close it before it is seen.
 */
export class StartupLoadingDismissal {
  private drawnInAt: number | null = null;
  private hideWhenReady = false;
  private done = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly close: () => void,
    private readonly minimumVisibleMs = 2_000,
    private readonly now: () => number = () => Date.now(),
    private readonly failsafeMs = 15_000,
  ) {}

  get isDone(): boolean {
    return this.done;
  }

  markDrawnIn(): void {
    if (this.drawnInAt !== null) return;
    this.drawnInAt = this.now();
    this.finishIfReady();
  }

  complete(immediately = false): void {
    if (immediately) {
      this.finishNow();
      return;
    }
    this.hideWhenReady = true;
    this.finishIfReady();
    // `evaluateFailsafe`: a splash that never reports drawing in still closes once the backend has answered.
    if (!this.done && this.drawnInAt === null) this.timer = setTimeout(() => this.finishNow(), this.failsafeMs);
  }

  private finishIfReady(): void {
    if (!this.hideWhenReady || this.done || this.drawnInAt === null) return;
    const remaining = this.minimumVisibleMs - (this.now() - this.drawnInAt);
    if (remaining <= 0) {
      this.finishNow();
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.finishIfReady(), remaining);
  }

  private finishNow(): void {
    if (this.done) return;
    this.done = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.close();
  }
}
