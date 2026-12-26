import type { GraphRenderColor, GraphRenderGlow } from '../pensieveApi';
import type { ConstellationDetailCaps } from './constellationDetailLevels';
import type { ForceLayoutMemory } from './constellationForceLayout';

export type ConstellationMode = 'solar_system' | 'clusters';
export type ConstellationTone = 'hub' | 'attention' | 'active' | 'context';
/** Color (constellationTypePalette) and shape both convey entity kind; tone is a state classification used for shape, label priority, and hub emphasis, never color. Agent tasks and everything else are orbs, idle checklist items are lower-saturation orbs without a ring, To-Dos are rounded squares. */
export type ConstellationForm = 'orb' | 'step' | 'todo';

export interface ResolvedNodeRenderStyle {
  color: GraphRenderColor | null;
  glow: GraphRenderGlow;
  scaleMultiplier: number;
  opacity: number;
  ringOverride: 1 | 2 | 3 | null;
  matchedRuleLabels: string[];
}

export interface DynamicLegendItem {
  key: string;
  label: string;
  color: GraphRenderColor | null;
  glow: GraphRenderGlow;
}

/** Where a right-click landed, in client (window) coordinates. */
export interface ConstellationContextPoint {
  clientX: number;
  clientY: number;
}

export interface ConstellationNode {
  id: string;
  entityType: string;
  displayName: string;
  sourceRecordId?: string | null;
  ownerSessionId?: string | null;
  canonicalKey?: string | null;
  workState?: string | null;
  waitingOnUser: boolean;
  pendingAgentAction?: boolean;
  /** The agent task is paused. It draws the running ring in gray. */
  paused?: boolean;
  /** The agent task has an update that has not been viewed. It wears a blue dot. */
  unread?: boolean;
  /** The user has staged an answer on this item that has not been sent yet. */
  decisionStaged?: boolean;
  /** The item has an open structured decision the user has not yet sent. */
  decisionPending?: boolean;
  priorityNum: number | null;
  severityNum: number | null;
  effortNum: number | null;
  dueAt: string | null;
  lastSyncedAt?: string | null;
  /** When the item last had activity, in milliseconds. An item known only through a link takes the time of the newest item that links to it. Null when nothing gives a time. */
  lastActivityMs?: number | null;
  /** When the item was created, in milliseconds. Null or absent when nothing gives a time. */
  createdMs?: number | null;
  /** The item's position in the result when the user has chosen a sort (0 is first). Absent when no sort is chosen, and for an item known only through a link. The layouts choose what to draw by this position, so a sort decides which items appear and not only how a list is ordered. */
  sortRank?: number | null;
  /** When the task's soonest scheduled follow-up check is due, in milliseconds. Null or absent when none is scheduled. */
  nextFollowUpMs?: number | null;
  /** Not finished. An agent task also counts as open while any item that belongs to it is still open, even if the task itself is marked finished. */
  isOpen?: boolean;
  openUrl?: string | null;
  summary: string;
  degree: number;
  hopDistance?: number | null;
  hasLocalWorkLinks?: boolean;
  isOverdue?: boolean;
  isStaleExternal?: boolean;
  ring: 0 | 1 | 2 | 3;
  radius: number;
  tone: ConstellationTone;
  form: ConstellationForm;
  /** Done, canceled, or archived: drawn as a desaturated, lower-opacity version of the type color. */
  isFinished: boolean;
  renderStyle?: ResolvedNodeRenderStyle;
  x: number;
  y: number;
  x3d: number;
  y3d: number;
  z3d: number;
  isFocal: boolean;
  isVirtualHub: boolean;
  attributes: Record<string, unknown>;
}

export interface ConstellationEdge {
  id: string;
  fromId: string;
  toId: string;
  edgeType: string;
  state: string;
  reason: string;
  /** The link is the record's own relationship, so the inspector offers no Remove link for it. */
  recordBacked?: boolean;
}

export interface ConstellationRingSpec {
  ring: 1 | 2 | 3;
  label: string;
  radius: number;
}

export interface ConstellationScene {
  mode: ConstellationMode;
  focalNodeId: string | null;
  nodes: ConstellationNode[];
  edges: ConstellationEdge[];
  rings: ConstellationRingSpec[];
  hubCandidates: Array<{ id: string; displayName: string; entityType: string; degree: number }>;
  dynamicLegendItems: DynamicLegendItem[];
  /** Links per node across every loaded and placeholder node, before layout caps hide any of them. */
  linkedCountById: ReadonlyMap<string, number>;
  /** How many items the map could draw at its highest detail, so "drawn of candidates" says honestly how much the caps are hiding. */
  candidateCount?: number;
  /** What the Global Clusters layout solved, for the next layout to start from. Absent for other layouts. */
  layoutMemory?: ForceLayoutMemory;
}

/** Everything a layout needs once the scene graph is built and render rules are applied. Layouts position nodes in place and return the ones to draw. */
export interface ConstellationLayoutInput {
  allNodes: ConstellationNode[];
  allEdges: ConstellationEdge[];
  nodeMap: ReadonlyMap<string, ConstellationNode>;
  localDegree: ReadonlyMap<string, number>;
  hubEntityTypes: ReadonlySet<string>;
  expandedNodeIds: ReadonlySet<string>;
  /** How much each layout may draw. Defaults to the lowest detail level. */
  caps?: ConstellationDetailCaps;
  /** The previous Global Clusters layout. The new one starts from it, so existing nodes stay where they were unless the data moved them. */
  previousLayout?: ForceLayoutMemory | null;
  /** How strongly Global Clusters pulls clusters together; see constellationGravity. Defaults to the layout's own spacing. */
  gravity?: number;
}
