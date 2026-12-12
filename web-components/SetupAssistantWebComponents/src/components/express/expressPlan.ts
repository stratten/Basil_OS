import type { ComfortLevel, ExpressItem, ExpressItemGroup, ExpressItemResult, ExpressApplyResult, ExpressPlan } from './expressTypes'

export const GROUP_ORDER: readonly ExpressItemGroup[] = ['downloads', 'learning', 'background', 'hotkeys']

export const GROUP_LABELS: Record<ExpressItemGroup, string> = {
  downloads: 'Models on this Mac',
  learning: 'Learning from your work',
  background: 'Listening and capture',
  hotkeys: 'Hotkeys',
}

const PERMISSION_LABELS: Record<string, string> = {
  screen_recording: 'screen recording access',
  microphone: 'microphone access',
}

const PERMISSION_ORDER = ['screen_recording', 'microphone'] as const

/** The plain summary shown first on the confirm screen for each comfort level. */
export function summaryForComfort(level: ComfortLevel, isYolo = false): string {
  if (level === 'cautious') {
    return 'Everything here stays on this Mac and needs no new macOS permission.'
  }
  if (level === 'balanced') {
    return 'This adds Activity Capture and Meeting and Call Detection to the Basil menu. They are switched on but do not start by themselves, and macOS asks for permission the first time you use them.'
  }
  if (isYolo) {
    return 'This turns on everything useful and downloads the models this Mac can run, except the Voice Listener, which starts unticked because it can react to sounds that are not you. Untick anything below that you do not want, or tick the Voice Listener if you want it. Anything under Listening and capture that stays ticked starts every time Basil launches.'
  }
  return 'This turns on everything you leave ticked below. Anything under Listening and capture starts every time Basil launches.'
}

export function comfortTitle(level: ComfortLevel): string {
  if (level === 'cautious') return 'Cautious'
  if (level === 'balanced') return 'Balanced'
  return 'All-in'
}

/** The items the person sees. A native item appears only when the app can act on it. */
export function visibleItems(plan: ExpressPlan, nativeHandledIds: ReadonlySet<string>): ExpressItem[] {
  return plan.items.filter(item => !item.native || nativeHandledIds.has(item.id))
}

/** The ids the review starts unticked: items the plan offers that it does not want on unless the person ticks them. */
export function defaultUntickedIds(plan: ExpressPlan): Set<string> {
  return new Set(plan.items.filter(item => item.selected && !item.default_ticked).map(item => item.id))
}

/** The ids that will be applied: every item the plan selected that the person has not unticked. */
export function selectedItemIds(items: readonly ExpressItem[], deselected: ReadonlySet<string>): string[] {
  return items.filter(item => item.selected && !deselected.has(item.id)).map(item => item.id)
}

export function groupItems(items: readonly ExpressItem[]): { group: ExpressItemGroup, items: ExpressItem[] }[] {
  return GROUP_ORDER
    .map(group => ({ group, items: items.filter(item => item.group === group) }))
    .filter(entry => entry.items.length > 0)
}

/** One sentence naming the macOS permissions the ticked items may trigger, or null when none are involved. */
export function permissionSentence(items: readonly ExpressItem[], selectedIds: readonly string[]): string | null {
  const wanted = new Set<string>()
  for (const item of items) {
    if (!selectedIds.includes(item.id)) continue
    for (const permission of item.permissions) wanted.add(permission)
  }
  const names = PERMISSION_ORDER.filter(permission => wanted.has(permission)).map(permission => PERMISSION_LABELS[permission])
  if (names.length === 0) return null
  return `macOS will ask for ${names.join(' and ')} the first time each is used.`
}

/** True when a preflight check failed, so the screen offers to check again. */
export function hasPreflightProblem(plan: ExpressPlan): boolean {
  return plan.preflight.some(check => !check.ok)
}

export function downloadSizeLabel(sizeGb: number | null): string | null {
  if (sizeGb === null || !Number.isFinite(sizeGb) || sizeGb <= 0) return null
  return sizeGb < 1 ? `${Math.round(sizeGb * 1024)} MB` : `${Number(sizeGb.toFixed(1))} GB`
}

export function failedResults(result: ExpressApplyResult): ExpressItemResult[] {
  return result.results.filter(item => item.outcome === 'failed')
}

export function itemStatusLabel(item: ExpressItem): string | null {
  if (item.already_done) return 'Already on'
  if (item.unavailable_reason) return 'Not available right now'
  return null
}

/** What each status label means, for the hover text on the label. The colors alone say little, so the words are given too. */
export const OUTCOME_EXPLANATIONS: Record<ExpressItemResult['outcome'], string> = {
  started: 'Green means it has begun. Its progress shows below.',
  applied: 'Green means this is on and finished.',
  skipped: 'Plain text means you unticked it or it was already on, so nothing was changed.',
  failed: 'Red means this did not finish and still needs you. The message beside it says what to do.',
}

export const CHECK_EXPLANATIONS = {
  ok: 'Green means this check passed.',
  problem: 'Red means this check found a problem you may want to fix before starting.',
} as const

/** The bottom line of an apply result, said before any detail: how many things need the person, or that nothing does. */
export function outcomeHeadline(result: ExpressApplyResult): string {
  const failed = result.results.filter(item => item.outcome === 'failed').length
  const worked = result.results.filter(item => item.outcome === 'applied' || item.outcome === 'started').length
  if (failed > 0) {
    const needs = failed === 1 ? '1 thing needs' : `${failed} things need`
    return worked > 0 ? `${needs} your attention. The other ${worked} went through.` : `${needs} your attention.`
  }
  if (worked === 0) return 'Nothing needed changing.'
  return worked === 1 ? 'The 1 thing you chose is set up.' : `All ${worked} things you chose are set up.`
}
