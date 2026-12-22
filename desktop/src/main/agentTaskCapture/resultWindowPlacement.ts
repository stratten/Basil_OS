export interface PlacementFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** `AgentTaskResultWidgetController.Placement`. Frames are in Electron screen coordinates, where y grows downward. */
export type ResultWindowPlacement =
  | { kind: 'anchoredLeftOfFrame'; frame: PlacementFrame }
  | { kind: 'topRightCurrentScreen' }
  | { kind: 'topRightScreenContainingFrame'; frame: PlacementFrame }
  | { kind: 'topRightLeavingCaptureSpace' };

/** `standaloneInitialSize` and `standaloneMinimumSize(sidebarExpanded: false)`. */
export const STANDALONE_RESULT_INITIAL_SIZE = { width: 444, height: 400 } as const;
export const STANDALONE_RESULT_MINIMUM_SIZE = { width: 444, height: 300 } as const;

const INTER_PANEL_GAP = 12;
const SCREEN_MARGIN = 20;
const CAPTURE_WIDGET_WIDTH_RESERVE = 160;

export interface PlacementScreens {
  /** The work area of the display containing a point. */
  workAreaAt: (point: { x: number; y: number }) => PlacementFrame;
  /** The pointer's position. */
  cursor: () => { x: number; y: number };
}

/** Port of `frameForPlacement(size:placement:fallbackFrame:)` for a window that is being created, so the pointer's display stands in for the unpositioned fallback frame. */
export function resultWindowFrame(size: { width: number; height: number }, placement: ResultWindowPlacement, screens: PlacementScreens): PlacementFrame {
  switch (placement.kind) {
    case 'anchoredLeftOfFrame':
      return { x: placement.frame.x - INTER_PANEL_GAP - size.width, y: placement.frame.y, width: size.width, height: size.height };
    case 'topRightScreenContainingFrame': {
      const center = { x: placement.frame.x + placement.frame.width / 2, y: placement.frame.y + placement.frame.height / 2 };
      const area = screens.workAreaAt(center);
      return { x: area.x + area.width - SCREEN_MARGIN - size.width, y: area.y + SCREEN_MARGIN, width: size.width, height: size.height };
    }
    case 'topRightCurrentScreen':
    case 'topRightLeavingCaptureSpace': {
      const area = screens.workAreaAt(screens.cursor());
      const reserve = placement.kind === 'topRightLeavingCaptureSpace' ? CAPTURE_WIDGET_WIDTH_RESERVE + INTER_PANEL_GAP : 0;
      return { x: area.x + area.width - SCREEN_MARGIN - reserve - size.width, y: area.y + SCREEN_MARGIN, width: size.width, height: size.height };
    }
  }
}
