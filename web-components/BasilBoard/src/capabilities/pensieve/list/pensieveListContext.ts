import { createContext, useContext } from 'react';
import type { GraphViewNode } from '../pensieveApi';
import type { ResolvedNodeRenderStyle } from '../constellation/constellationTypes';

/** Where a right-click or an Actions button press landed, in client (window) coordinates. */
export interface ListMenuPoint {
  clientX: number;
  clientY: number;
}

/** What a row in the grouped cards or the table needs from the host that owns selection, the right-click menu and the view's render rules. */
export interface PensieveListActions {
  /** The item shown in the inspector, or null. */
  selectedId: string | null;
  /** The item whose right-click menu is open, or null. */
  menuId: string | null;
  /** The item triage is currently on, or null when triage is not running. */
  triageId: string | null;
  select: (node: GraphViewNode) => void;
  openMenu: (node: GraphViewNode, point: ListMenuPoint) => void;
  /** What the view's highlight rules say about an item: color, opacity and the labels of the rules that matched. */
  renderStyleOf: (nodeId: string) => ResolvedNodeRenderStyle | undefined;
}

export const PensieveListContext = createContext<PensieveListActions | null>(null);

/** The host's actions, or null when a row is rendered without a host. Rows then fall back to opening the record when the title is clicked. */
export function usePensieveListActions(): PensieveListActions | null {
  return useContext(PensieveListContext);
}
