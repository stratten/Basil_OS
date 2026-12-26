import type { PhoneControlAuditEntry, PhoneControlPeer } from '../../types'
import { auditLabel, formatClock, platformLabel } from './phoneControlFormat'

interface PhoneControlDevicesProps {
  peers: PhoneControlPeer[]
  audit: PhoneControlAuditEntry[]
  onRevoke: (peer: PhoneControlPeer) => void
}

export function PhoneControlDevices({ peers, audit, onRevoke }: PhoneControlDevicesProps) {
  const active = peers.filter((peer) => !peer.revokedAt)
  const removed = peers.filter((peer) => peer.revokedAt)
  return (
    <>
      {active.length === 0 ? (
        <p className="phone-control-hint">No phone is paired yet.</p>
      ) : (
        <ul className="phone-control-list" aria-label="Paired devices">
          {active.map((peer) => (
            <li key={peer.peerId} className="phone-control-row">
              <div className="phone-control-row-text">
                <span className="phone-control-row-title">{peer.displayName || 'Unnamed device'}</span>
                <span className="phone-control-row-detail">{platformLabel(peer.platform)}. Paired {formatClock(peer.pairedAt)}. Last seen {formatClock(peer.lastSeenAt)}.</span>
              </div>
              <button type="button" className="phone-control-remove-button" onClick={() => onRevoke(peer)}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      {removed.length > 0 && <p className="phone-control-hint">{removed.length} removed device{removed.length === 1 ? '' : 's'} can no longer connect.</p>}
      {audit.length > 0 && (
        <details className="phone-control-activity">
          <summary>Recent activity</summary>
          <ul className="phone-control-list">
            {audit.slice(0, 15).map((entry, index) => (
              <li key={`${entry.at}-${index}`} className="phone-control-row">
                <div className="phone-control-row-text">
                  <span className="phone-control-row-title">{auditLabel(entry)}</span>
                  <span className="phone-control-row-detail">{formatClock(entry.at)}{entry.detail ? `. ${entry.detail}` : ''}</span>
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  )
}
