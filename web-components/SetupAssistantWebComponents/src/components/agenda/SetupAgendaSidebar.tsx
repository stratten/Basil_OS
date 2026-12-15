import { type CSSProperties, memo, type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { SmoothReveal } from '@/components/intro/SmoothReveal'
import { prefersReducedMotion } from '@/components/motion/prefersReducedMotion'
import type {
  SetupSessionAgendaItem,
  SetupSessionAgendaItemStatus,
} from '@/state/setupAssistantStore'

import { SetupAgendaLegend } from './SetupAgendaLegend'
import { agendaPillState, isAgendaItemSelectable, PILL_LABELS } from './agendaPillState'

// Sticky left-rail sidebar that renders the session agenda. The agenda
// is the visible spine of the setup session: the things Basil and the
// user are working through together.
//
// Two shapes, switched by `isCollapsed`:
//
//   - Expanded: title + "N of M done" subhead, then a card per agenda
//     item with a status pill and kind-keyed left-edge accent.
//   - Collapsed: a ~64px-wide rail with a circular progress ring
//     (N / M) at the top, a vertical strip of status dots in the
//     middle (one per agenda item, tooltipped with its title). Pure
//     visuals; no vertical-text labels.
//
// The open and close button is in the same corner in both shapes, and
// a click anywhere else on the sidebar (outside its own buttons, links
// and legend, and not while text is being selected) does the same, as
// the run rail in the task window does. The button stays as the
// keyboard route.
//
// When the agenda hasn't been proposed yet (orientation phase or the
// first conversation turn before propose_session_agenda fires), the
// expanded form shows an honest empty state and the collapsed form
// shows an inert placeholder ring.

export interface SetupAgendaSidebarProps {
  items: SetupSessionAgendaItem[]
  isCollapsed: boolean
  onToggleCollapsed: (collapsed: boolean) => void
  onEntranceChange?: (isEntering: boolean) => void
  /** True while the agent is in the middle of a turn. It is what turns the in-progress item's label into "Working now". */
  isAgentWorking?: boolean
  /** Asks the agent to start this item next. When omitted, items are not clickable. */
  onSelectItem?: (item: SetupSessionAgendaItem) => void
  /** Plain titles of the changes that were actually applied during setup, shown so the person can see what has been saved. */
  savedSoFar?: readonly string[]
  /** Optional drag-to-resize handle rendered along the sidebar's right edge while expanded. */
  resizeHandle?: ReactNode
}

const STATUS_ORDER: Record<SetupSessionAgendaItemStatus, number> = {
  in_progress: 0,
  pending: 1,
  deferred: 2,
  completed: 3,
  skipped: 4,
}

// Anything inside the sidebar that does something of its own, so a click on it never also opens or closes the sidebar.
const OWN_CONTROL_SELECTOR = 'button, a, summary, details, input, textarea, select, [role="button"], [role="separator"]'

function isBackgroundClick(event: MouseEvent<HTMLElement>): boolean {
  if (!(event.target instanceof Element) || event.target.closest(OWN_CONTROL_SELECTOR)) return false
  // Dragging across the agenda text to copy it must not close the sidebar.
  const selection = typeof window.getSelection === 'function' ? window.getSelection() : null
  return !selection || selection.isCollapsed
}

const ENTRANCE_ANIMATION = 'setupEnterRise'
const REORDER_DURATION_MS = 320
const REORDER_EASING = 'cubic-bezier(0.2, 0.8, 0.2, 1)'

function SetupAgendaSidebarComponent({
  items,
  isCollapsed,
  onToggleCollapsed,
  onEntranceChange,
  isAgentWorking = false,
  onSelectItem,
  savedSoFar = [],
  resizeHandle,
}: SetupAgendaSidebarProps) {
  const hasItems = items.length > 0
  const summary = computeAgendaSummary(items)
  const sortedItems = hasItems ? sortItemsForDisplay(items) : []

  // Items present at mount (a remount or a restored session) count as already seen so they never replay the entrance.
  const seenItemIdsRef = useRef<Set<string> | null>(null)
  if (seenItemIdsRef.current === null) seenItemIdsRef.current = new Set(items.map(item => item.id))
  const itemTopsRef = useRef<Map<string, number>>(new Map())
  const [listElement, setListElement] = useState<HTMLOListElement | null>(null)
  const [enteringItemIds, setEnteringItemIds] = useState<ReadonlySet<string>>(() => new Set())
  const onEntranceChangeRef = useRef(onEntranceChange)
  onEntranceChangeRef.current = onEntranceChange
  const isEntering = enteringItemIds.size > 0

  useLayoutEffect(() => {
    const seenItemIds = seenItemIdsRef.current as Set<string>
    const newItemIds = items.map(item => item.id).filter(id => !seenItemIds.has(id))
    if (newItemIds.length === 0) return
    newItemIds.forEach(id => seenItemIds.add(id))
    if (isCollapsed || prefersReducedMotion()) return
    setEnteringItemIds(current => new Set([...current, ...newItemIds]))
  }, [items, isCollapsed])

  useLayoutEffect(() => {
    if (isCollapsed && isEntering) setEnteringItemIds(new Set())
  }, [isCollapsed, isEntering])

  // Finish at once when nothing is actually animating (reduced motion via CSS, or no Web Animations support) so a held first message can never stall.
  useLayoutEffect(() => {
    if (!isEntering || !listElement) return
    const hasRunningEntrance = typeof listElement.getAnimations === 'function'
      && listElement.getAnimations({ subtree: true }).some(animation => (
        (animation as CSSAnimation).animationName === ENTRANCE_ANIMATION
        && animation.playState !== 'finished'
      ))
    if (!hasRunningEntrance) setEnteringItemIds(new Set())
  }, [isEntering, listElement, enteringItemIds])

  useEffect(() => {
    if (!listElement) return undefined
    const handleAnimationEnd = (event: AnimationEvent) => {
      if (event.animationName !== ENTRANCE_ANIMATION || !(event.target instanceof HTMLElement)) return
      const itemId = event.target.dataset.agendaItemId
      if (!itemId) return
      setEnteringItemIds(current => {
        if (!current.has(itemId)) return current
        const next = new Set(current)
        next.delete(itemId)
        return next
      })
    }
    listElement.addEventListener('animationend', handleAnimationEnd)
    return () => listElement.removeEventListener('animationend', handleAnimationEnd)
  }, [listElement])

  useEffect(() => {
    onEntranceChangeRef.current?.(isEntering)
  }, [isEntering])

  useEffect(() => () => onEntranceChangeRef.current?.(false), [])

  // A reorder (for example an item moving up to "Working on") slides each card from its previous slot instead of jumping.
  useLayoutEffect(() => {
    if (!listElement) {
      itemTopsRef.current = new Map()
      return
    }
    const nextTops = new Map<string, number>()
    const canAnimate = !prefersReducedMotion()
    for (const child of Array.from(listElement.children)) {
      if (!(child instanceof HTMLElement)) continue
      const itemId = child.dataset.agendaItemId
      if (!itemId) continue
      const top = child.offsetTop
      nextTops.set(itemId, top)
      const previousTop = itemTopsRef.current.get(itemId)
      if (canAnimate && previousTop !== undefined && previousTop !== top && typeof child.animate === 'function') {
        child.animate(
          [{ transform: `translateY(${previousTop - top}px)` }, { transform: 'translateY(0)' }],
          { duration: REORDER_DURATION_MS, easing: REORDER_EASING },
        )
      }
    }
    itemTopsRef.current = nextTops
  })

  const enteringOrder = new Map<string, number>()
  sortedItems.forEach(item => {
    if (enteringItemIds.has(item.id)) enteringOrder.set(item.id, enteringOrder.size)
  })

  if (isCollapsed) {
    return (
      <aside
        className="setup-agenda-sidebar is-collapsed"
        aria-label="Setup agenda (collapsed)"
        onClick={event => { if (isBackgroundClick(event)) onToggleCollapsed(false) }}
      >
        <button
          type="button"
          className="setup-agenda-sidebar-toggle"
          aria-label="Expand agenda"
          aria-expanded={false}
          aria-controls="setup-agenda-sidebar-body"
          onClick={() => onToggleCollapsed(false)}
        >
          <ChevronRightIcon />
        </button>
        <CollapsedSummaryRing summary={summary} hasItems={hasItems} />
        {hasItems && (
          <ol className="setup-agenda-collapsed-dot-strip" aria-hidden="true">
            {sortedItems.map(item => (
              <li
                key={item.id}
                className={`setup-agenda-collapsed-dot state-${item.status}`}
                title={`${item.title} (${PILL_LABELS[agendaPillState(item, isAgentWorking)]})`}
              />
            ))}
          </ol>
        )}
      </aside>
    )
  }

  return (
    <aside
      className="setup-agenda-sidebar"
      aria-label="Setup agenda"
      onClick={event => { if (isBackgroundClick(event)) onToggleCollapsed(true) }}
    >
      <header className="setup-agenda-sidebar-header">
        <div className="setup-agenda-sidebar-header-text">
          <h2 className="setup-agenda-sidebar-title">What we're covering</h2>
          {hasItems && (
            <p className="setup-agenda-sidebar-summary">
              {summary.completed} of {summary.total} done
              {summary.skipped > 0 && (
                <span className="setup-agenda-sidebar-summary-skipped">
                  , {summary.skipped} skipped
                </span>
              )}
            </p>
          )}
          {hasItems && summary.total > 0 && (
            <div
              className="setup-agenda-sidebar-progress"
              role="progressbar"
              aria-label="Setup progress"
              aria-valuemin={0}
              aria-valuemax={summary.total}
              aria-valuenow={summary.completed}
            >
              <span style={{ width: `${Math.round((summary.completed / summary.total) * 100)}%` }} />
            </div>
          )}
        </div>
        <button
          type="button"
          className="setup-agenda-sidebar-toggle"
          aria-label="Collapse agenda"
          aria-expanded={true}
          aria-controls="setup-agenda-sidebar-body"
          onClick={() => onToggleCollapsed(true)}
        >
          <ChevronLeftIcon />
        </button>
      </header>
      <div className="setup-agenda-sidebar-body" id="setup-agenda-sidebar-body">
        <SmoothReveal open={!hasItems}>
          <p className="setup-agenda-sidebar-empty">
            I'll lay out what we should cover here once we get into the setup conversation.
          </p>
        </SmoothReveal>
        <SmoothReveal open={hasItems}>
          <SetupAgendaLegend />
          <ol ref={setListElement} className="setup-agenda-sidebar-list">
            {sortedItems.map(item => {
              const enteringIndex = enteringOrder.get(item.id)
              const pillState = agendaPillState(item, isAgentWorking)
              const canSelect = Boolean(onSelectItem) && isAgendaItemSelectable(item)
              const content = (
                <>
                  <div className="setup-agenda-sidebar-item-row">
                    <span
                      className={`setup-agenda-sidebar-status-pill pill-${pillState}`}
                      title={PILL_LABELS[pillState]}
                    >
                      {PILL_LABELS[pillState]}
                    </span>
                    <span className="setup-agenda-sidebar-item-title">{item.title}</span>
                  </div>
                  {item.intent && (
                    <p className="setup-agenda-sidebar-item-intent">{item.intent}</p>
                  )}
                </>
              )
              return (
                <li
                  key={item.id}
                  className={`setup-agenda-sidebar-item state-${item.status} kind-${item.kind}${pillState === 'working' ? ' is-working' : ''}${canSelect ? ' is-selectable' : ''}${enteringIndex !== undefined ? ' is-entering' : ''}`}
                  data-kind={item.kind}
                  data-agenda-item-id={item.id}
                  style={enteringIndex !== undefined
                    ? ({ '--agenda-enter-index': enteringIndex } as CSSProperties)
                    : undefined}
                >
                  {canSelect ? (
                    <button
                      type="button"
                      className="setup-agenda-sidebar-item-button"
                      disabled={isAgentWorking}
                      title={isAgentWorking ? 'I am in the middle of something. You can pick this once I am done.' : 'Start this one next'}
                      onClick={() => onSelectItem?.(item)}
                    >
                      {content}
                    </button>
                  ) : content}
                </li>
              )
            })}
          </ol>
          {savedSoFar.length > 0 && (
            <section className="setup-agenda-saved" aria-label="Saved so far">
              <h3 className="setup-agenda-saved-title">Saved so far</h3>
              <ul className="setup-agenda-saved-list">
                {savedSoFar.map((title, index) => <li key={`${index}-${title}`}>{title}</li>)}
              </ul>
            </section>
          )}
        </SmoothReveal>
      </div>
      {resizeHandle}
    </aside>
  )
}

export const SetupAgendaSidebar = memo(SetupAgendaSidebarComponent)

interface AgendaSummary {
  completed: number
  total: number
  skipped: number
}

// Skipped items still count toward `total` (they remain visible in the
// agenda); they're surfaced separately as "N skipped" so the user can
// see at a glance that not everything in the denominator is still on
// the work list.
function computeAgendaSummary(items: SetupSessionAgendaItem[]): AgendaSummary {
  let completed = 0
  let skipped = 0
  for (const item of items) {
    if (item.status === 'completed') completed += 1
    else if (item.status === 'skipped') skipped += 1
  }
  return { completed, total: items.length, skipped }
}

function CollapsedSummaryRing({
  summary,
  hasItems,
}: {
  summary: AgendaSummary
  hasItems: boolean
}) {
  if (!hasItems || summary.total === 0) {
    return (
      <div
        className="setup-agenda-collapsed-ring is-empty"
        role="img"
        aria-label="Agenda has no items yet"
        title="Agenda will appear once we start the conversation"
      >
        <ProgressRing completed={0} total={0} />
      </div>
    )
  }
  const tooltipBase = `${summary.completed} of ${summary.total} done`
  const tooltip = summary.skipped > 0
    ? `${tooltipBase}, ${summary.skipped} skipped`
    : tooltipBase
  return (
    <div
      className="setup-agenda-collapsed-ring"
      role="img"
      aria-label={tooltip}
      title={tooltip}
    >
      <ProgressRing completed={summary.completed} total={summary.total} />
    </div>
  )
}

function ProgressRing({ completed, total }: { completed: number; total: number }) {
  const size = 40
  const stroke = 4
  const radius = (size - stroke) / 2
  const circumference = 2 * Math.PI * radius
  const progress = total > 0 ? Math.min(1, completed / total) : 0
  const dashOffset = circumference * (1 - progress)

  return (
    <svg
      className="setup-agenda-progress-ring"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
    >
      <circle
        className="setup-agenda-progress-ring-track"
        cx={size / 2}
        cy={size / 2}
        r={radius}
        strokeWidth={stroke}
        fill="none"
      />
      {total > 0 && (
        <circle
          className="setup-agenda-progress-ring-fill"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          strokeWidth={stroke}
          fill="none"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          strokeLinecap="round"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      )}
      <text
        className="setup-agenda-progress-ring-label"
        x="50%"
        y="50%"
        textAnchor="middle"
        dominantBaseline="central"
      >
        {total > 0 ? `${completed}/${total}` : '–'}
      </text>
    </svg>
  )
}

function ChevronLeftIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path
        d="M8.5 3L5 7L8.5 11"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ChevronRightIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path
        d="M5.5 3L9 7L5.5 11"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

// Display order: in_progress items rise to the top, then pending, then
// deferred, then completed, then skipped. Within a status, original
// order from the agent is preserved. This keeps "what Basil is doing
// right now" visually closest to the conversation and gently buries
// resolved items at the bottom without removing them from view.
function sortItemsForDisplay(
  items: SetupSessionAgendaItem[],
): SetupSessionAgendaItem[] {
  return [...items]
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const orderDiff = STATUS_ORDER[a.item.status] - STATUS_ORDER[b.item.status]
      if (orderDiff !== 0) return orderDiff
      return a.index - b.index
    })
    .map(entry => entry.item)
}
