import { APPROVAL_BY_VOICE_HINT, APPROVAL_ON_SCREEN_HINT } from '../../app/voiceModeText'
import type { LiveSession } from '../../types'

/** What Basil is waiting on. These stay above the feed so a long conversation never scrolls them out of sight. */
export function Callouts({ live }: { live: LiveSession }) {
  return (
    <>
      {live.question && (
        <div className="vm-callout vm-callout--question" role="alert">
          <p className="vm-callout-title">Basil is waiting for your answer</p>
          <p className="vm-callout-text">{live.question}</p>
          <p className="vm-callout-hint">Say yes or no.</p>
        </div>
      )}
      {live.approvals.map((approval) => (
        <div key={approval.approval_id} className="vm-callout vm-callout--approval" role="alert">
          <p className="vm-callout-title">Waiting for your approval</p>
          <p className="vm-callout-text">{approval.summary}</p>
          {approval.reason && approval.reason !== approval.summary && <p className="vm-callout-hint">{approval.reason}</p>}
          <p className="vm-callout-hint">{approval.by_voice ? APPROVAL_BY_VOICE_HINT : APPROVAL_ON_SCREEN_HINT}</p>
        </div>
      ))}
    </>
  )
}
