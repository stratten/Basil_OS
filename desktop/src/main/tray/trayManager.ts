/**
 * 27-state tray icon matrix matching Basil's canonical StatusBarIcon_T{N|G|R}_M{N|G|Y}_B{N|G|Y}.png assets
 * (as the original Swift status bar item did).
 * T (Top dot):    N = inactive, G = hotkey active, R = recording
 * M (Middle dot): N = voice disabled, Y = voice enabled/idle, G = voice active
 * B (Bottom dot): N = activity disabled, Y = activity enabled/idle, G = activity capture running
 */

export type TopDotState = 'N' | 'G' | 'R';
export type MiddleDotState = 'N' | 'G' | 'Y';
export type BottomDotState = 'N' | 'G' | 'Y';

export interface TrayState {
  top: TopDotState;
  middle: MiddleDotState;
  bottom: BottomDotState;
}

export const INITIAL_TRAY_STATE: TrayState = {
  top: 'N',
  middle: 'N',
  bottom: 'N',
};

export function trayIconFilename(state: TrayState): string {
  return `StatusBarIcon_T${state.top}_M${state.middle}_B${state.bottom}.png`;
}

export function enumerateAllTrayIconFilenames(): string[] {
  const tops: TopDotState[] = ['N', 'G', 'R'];
  const middles: MiddleDotState[] = ['N', 'G', 'Y'];
  const bottoms: BottomDotState[] = ['N', 'G', 'Y'];
  const names: string[] = [];
  for (const top of tops) {
    for (const middle of middles) {
      for (const bottom of bottoms) {
        names.push(trayIconFilename({ top, middle, bottom }));
      }
    }
  }
  return names;
}

export class TrayStateMachine {
  private state: TrayState = { ...INITIAL_TRAY_STATE };
  private listeners: Array<(state: TrayState, filename: string) => void> = [];

  getState(): TrayState {
    return { ...this.state };
  }

  update(patch: Partial<TrayState>): TrayState {
    const next: TrayState = {
      top: patch.top ?? this.state.top,
      middle: patch.middle ?? this.state.middle,
      bottom: patch.bottom ?? this.state.bottom,
    };
    const changed =
      next.top !== this.state.top ||
      next.middle !== this.state.middle ||
      next.bottom !== this.state.bottom;
    this.state = next;
    if (changed) {
      const file = trayIconFilename(next);
      for (const listener of this.listeners) {
        listener(this.getState(), file);
      }
    }
    return this.getState();
  }

  onChange(listener: (state: TrayState, filename: string) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((fn) => fn !== listener);
    };
  }
}
