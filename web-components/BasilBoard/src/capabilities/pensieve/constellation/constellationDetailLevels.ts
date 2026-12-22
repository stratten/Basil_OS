import { INITIAL_BATCH_LIMIT, MAX_PAGE_LIMIT } from '../pensieveViews';

/** What the map draws at one detail level. Loading more items and drawing more of them move together, so a higher level never loads items the layout then refuses to draw. */
export interface ConstellationDetailCaps {
  /** Cluster centers in Global Clusters. */
  macroHubs: number;
  /** Children drawn around each cluster center. */
  kidsPerHub: number;
  /** Items not linked to any cluster center that are still drawn. */
  unclustered: number;
  /** Items that are only known through a link, drawn as context, on top of the loaded items. */
  placeholderBudget: number;
  /** Direct neighbors of the focused item in a solar system. */
  solarDirect: number;
  /** Second-hop neighbors of the focused item in a solar system. */
  solarSecondHop: number;
}

interface DetailLevel {
  /** The page limit the loader asks for. Level 0 keeps the quick first page, which the loader then grows on its own. */
  pageLimit: number;
  caps: ConstellationDetailCaps;
}

const DETAIL_LEVELS: readonly DetailLevel[] = [
  { pageLimit: INITIAL_BATCH_LIMIT, caps: { macroHubs: 16, kidsPerHub: 18, unclustered: 36, placeholderBudget: 55, solarDirect: 48, solarSecondHop: 20 } },
  { pageLimit: 300, caps: { macroHubs: 24, kidsPerHub: 30, unclustered: 72, placeholderBudget: 110, solarDirect: 72, solarSecondHop: 40 } },
  { pageLimit: 450, caps: { macroHubs: 32, kidsPerHub: 42, unclustered: 108, placeholderBudget: 165, solarDirect: 96, solarSecondHop: 60 } },
  { pageLimit: MAX_PAGE_LIMIT, caps: { macroHubs: 40, kidsPerHub: 54, unclustered: 144, placeholderBudget: 220, solarDirect: 120, solarSecondHop: 80 } },
  { pageLimit: MAX_PAGE_LIMIT, caps: { macroHubs: 48, kidsPerHub: 66, unclustered: 180, placeholderBudget: 275, solarDirect: 144, solarSecondHop: 100 } },
];

export const DEFAULT_DETAIL_LEVEL = 0;
export const MAX_DETAIL_LEVEL = DETAIL_LEVELS.length - 1;
/** How far below the default the map can be narrowed. Each step down keeps `FEWER_STEP_RATIO` of the caps above it, so eight steps leave a handful of the newest, most urgent items. */
export const MIN_DETAIL_LEVEL = -8;
const FEWER_STEP_RATIO = 0.7;
/** From this level up the map holds enough items that it may feel slower, so the control says so. */
export const LARGE_MAP_DETAIL_LEVEL = 3;

export function clampDetailLevel(level: number): number {
  if (!Number.isFinite(level)) return DEFAULT_DETAIL_LEVEL;
  return Math.min(MAX_DETAIL_LEVEL, Math.max(MIN_DETAIL_LEVEL, Math.trunc(level)));
}

/** The default caps narrowed `steps` times. Never below one cluster center with one child, so the map always shows something. */
function narrowedCaps(steps: number): ConstellationDetailCaps {
  const base = DETAIL_LEVELS[DEFAULT_DETAIL_LEVEL].caps;
  const keep = Math.pow(FEWER_STEP_RATIO, steps);
  const scaled = (value: number, floor: number) => Math.max(floor, Math.round(value * keep));
  return {
    macroHubs: scaled(base.macroHubs, 1),
    kidsPerHub: scaled(base.kidsPerHub, 1),
    unclustered: scaled(base.unclustered, 1),
    placeholderBudget: scaled(base.placeholderBudget, 1),
    solarDirect: scaled(base.solarDirect, 2),
    solarSecondHop: scaled(base.solarSecondHop, 0),
  };
}

export function detailCapsForLevel(level: number): ConstellationDetailCaps {
  const clamped = clampDetailLevel(level);
  return clamped < DEFAULT_DETAIL_LEVEL ? narrowedCaps(DEFAULT_DETAIL_LEVEL - clamped) : DETAIL_LEVELS[clamped].caps;
}

/** A level below the default draws less of what is already loaded, so it asks for the same page as the default and never reloads the view. */
export function pageLimitForDetailLevel(level: number): number {
  return DETAIL_LEVELS[Math.max(DEFAULT_DETAIL_LEVEL, clampDetailLevel(level))].pageLimit;
}
