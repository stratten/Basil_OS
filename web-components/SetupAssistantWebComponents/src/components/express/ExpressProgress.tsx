import DisclosureSection from '@shared/disclosure/DisclosureSection'

import { ModelDownloadRows } from '@/components/layout/ModelDownloadRows'
import { startableRows } from '@/components/layout/starterDownloads'
import { useModelStarts } from '@/components/layout/useModelStarts'
import { SetupStepActions } from '@/components/layout/SetupStepActions'
import { SetupWorkingIndicator } from '@/components/motion/SetupWorkingIndicator'
import type { SetupAgentModelAccess } from '@/types'

import { OUTCOME_EXPLANATIONS, outcomeHeadline } from './expressPlan'
import type { ExpressApplyResult, ExpressItemOutcome } from './expressTypes'
import { SetupReceiptSection } from './SetupReceiptSection'
import { useExpressRoute } from './useExpressRoute'

const OUTCOME_LABELS: Record<ExpressItemOutcome, string> = {
  started: 'Started',
  applied: 'Done',
  skipped: 'Skipped',
  failed: 'Needs attention',
}

interface Props {
  result: ExpressApplyResult
  onSelectModelAccess: (access: SetupAgentModelAccess) => void
  onFinished: () => void
  onChooseManual: () => void
}

/** After "Do it": what was done, live download progress, the receipt, and a Continue that waits for the thinking model. */
export function ExpressProgress({ result, onSelectModelAccess, onFinished, onChooseManual }: Props) {
  const existingRoute = result.existing_route ?? null
  const keepsExistingRoute = existingRoute !== null
  const route = useExpressRoute({ thinkingModelId: result.thinking_model_id, existingRoute, onSelectModelAccess })
  const { startingIds, error, startRows } = useModelStarts(route.refreshNow)
  // A started download is already shown as a progress row below, so the list only repeats the other outcomes.
  const notes = result.results.filter(item => item.outcome !== 'started')
  const receiptKey = `${route.state}|${route.rows.map(row => `${row.id}:${row.state}`).join(',')}`

  return (
    <section className="phase-section express-progress">
      <p className="eyebrow">Setting up</p>
      <h2>{route.state === 'ready' ? 'This Mac is ready.' : 'Getting this Mac ready.'}</h2>

      <p className="express-bottom-line">{outcomeHeadline(result)}</p>

      {notes.length > 0 && (
        <DisclosureSection className="express-results-tray" summary={`What happened, item by item (${notes.length})`} defaultOpen={notes.some(item => item.outcome === 'failed')}>
          <ul className="express-results" aria-live="polite">
            {notes.map(item => (
              <li key={item.id} className={`express-result express-result--${item.outcome}`} role={item.outcome === 'failed' ? 'alert' : undefined}>
                <span className="express-result-state" title={OUTCOME_EXPLANATIONS[item.outcome]}>{OUTCOME_LABELS[item.outcome]}</span>
                <span>{item.message}</span>
              </li>
            ))}
          </ul>
        </DisclosureSection>
      )}

      {route.rows.length > 0 ? (
        <ModelDownloadRows
          rows={route.rows}
          startingIds={startingIds}
          error={error}
          onStart={(row, method) => { void startRows([row], method) }}
          onStartAll={(method) => { void startRows(startableRows(route.rows), method) }}
        />
      ) : route.state === 'waiting' ? (
        <SetupWorkingIndicator className="express-working" label="Checking the downloads." />
      ) : null}

      {route.state === 'waiting' && (
        <p className="express-note" role="status">I'll let you continue as soon as the thinking model has finished downloading. You can leave this open while it works.</p>
      )}
      {route.state === 'selecting' && (
        <p className="express-note" role="status">{keepsExistingRoute ? 'Confirming how I think…' : 'Confirming the local model as how I think…'}</p>
      )}
      {route.state === 'ready' && keepsExistingRoute && (
        <p className="express-note" role="status">
          I'll keep thinking with {existingRoute?.label ?? 'the route you already use'}.
          {result.thinking_model_id ? ' The local thinking model keeps downloading in the background, and I will not switch to it unless you choose that in Settings.' : ''}
        </p>
      )}
      {route.state === 'ready' && !keepsExistingRoute && <p className="express-note" role="status">The thinking model is ready, and I'll use it.</p>}
      {route.state === 'needs_manual' && route.message && <p className="express-error" role="alert">{route.message}</p>}

      <SetupReceiptSection refreshKey={receiptKey} />

      <p className="express-note">
        To bring in your history, a profile, or exports from another app, open Settings, then Personalization, then Personal Context, whenever you like. Anything it finds is proposed to you, and you approve each memory one at a time before I keep it.
      </p>

      <SetupStepActions>
        <div className="express-actions">
          <button type="button" className="primary-button express-continue" disabled={route.state !== 'ready'} onClick={onFinished}>
            Continue to our conversation
          </button>
          <button type="button" className="secondary-button" onClick={onChooseManual}>
            Choose how I think instead
          </button>
        </div>
      </SetupStepActions>
    </section>
  )
}
