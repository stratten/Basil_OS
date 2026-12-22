export type TranscriptionHotkeyControllerState = 'idle' | 'starting' | 'recording' | 'processing' | 'failed';

export type TranscriptionHotkeyPressAction = { kind: 'start'; gestureId: number } | { kind: 'cancelStartup' } | { kind: 'stopRecording' } | { kind: 'none' };

export type TranscriptionHotkeyReleaseAction = { kind: 'deferStop'; gestureId: number } | { kind: 'stopRecording' } | { kind: 'none' };

/** Port of `TranscriptionHotkeyGestureState`: a double press that starts recording owns its release, so holding past the push-to-talk threshold stops the recording when the key comes up. */
export class TranscriptionHotkeyGesture {
  private owned: { id: number; hasDeferredStop: boolean } | null = null;
  private nextId = 0;

  acceptPress(state: TranscriptionHotkeyControllerState): TranscriptionHotkeyPressAction {
    this.owned = null;
    switch (state) {
      case 'idle':
      case 'failed': {
        const gestureId = ++this.nextId;
        this.owned = { id: gestureId, hasDeferredStop: false };
        return { kind: 'start', gestureId };
      }
      case 'starting':
        return { kind: 'cancelStartup' };
      case 'recording':
        return { kind: 'stopRecording' };
      case 'processing':
        return { kind: 'none' };
    }
  }

  release(holdDurationMs: number, thresholdMs: number, pushToTalkEnabled: boolean, state: TranscriptionHotkeyControllerState): TranscriptionHotkeyReleaseAction {
    const gesture = this.owned;
    if (!gesture) return { kind: 'none' };
    if (!pushToTalkEnabled || holdDurationMs < thresholdMs) {
      this.owned = null;
      return { kind: 'none' };
    }
    switch (state) {
      case 'recording':
        this.owned = null;
        return { kind: 'stopRecording' };
      case 'idle':
      case 'starting':
        gesture.hasDeferredStop = true;
        return { kind: 'deferStop', gestureId: gesture.id };
      case 'processing':
      case 'failed':
        this.owned = null;
        return { kind: 'none' };
    }
  }

  consumeDeferredStop(gestureId: number): boolean {
    const gesture = this.owned;
    if (!gesture || gesture.id !== gestureId || !gesture.hasDeferredStop) return false;
    this.owned = null;
    return true;
  }

  reset(): void {
    this.owned = null;
  }
}
