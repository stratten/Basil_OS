import type { PhoneControlService } from '../../types'
import { formatClock, formatCode, platformLabel } from './phoneControlFormat'

interface PhoneControlPairingCardProps {
  service: PhoneControlService | null
  trustFolderAccess: boolean
  onStart: () => void
  onStop: () => void
  onConfirm: (pairingRequestId: string) => void
  onDeny: (pairingRequestId: string) => void
}

export function PhoneControlPairingCard({ service, trustFolderAccess, onStart, onStop, onConfirm, onDeny }: PhoneControlPairingCardProps) {
  if (!service) {
    return <p className="phone-control-hint">Turn Work from Anywhere on and choose where Basil shares its files to pair a phone.</p>
  }
  const pairing = service.pairing
  const confirmingPairing = pairing && pairing.trustLevel === 'confirm'
  return (
    <div className="phone-control-pairing">
      {confirmingPairing ? (
        <div className="phone-control-code-card">
          <p className="phone-control-hint">On your phone, open Basil, go to the Agents tab, choose this Mac, and enter this code.</p>
          <p className="phone-control-code" aria-label={`Pairing code ${pairing.code.split('').join(' ')}`}>{formatCode(pairing.code)}</p>
          <p className="phone-control-hint">Expires at {formatClock(pairing.expiresAt)}. You will also confirm the phone here before it is trusted.</p>
          <button type="button" className="secondary-button" onClick={onStop}>Stop pairing</button>
        </div>
      ) : (
        <div className="phone-control-actions">
          <button type="button" className="primary-button" onClick={onStart}>Pair a phone</button>
          {trustFolderAccess && <p className="phone-control-hint">Folder access is on, so a phone that can open the shared folder is enrolled without a code.</p>}
        </div>
      )}
      {service.pendingConfirmations.length > 0 && (
        <ul className="phone-control-list" aria-label="Phones waiting for your confirmation">
          {service.pendingConfirmations.map((item) => (
            <li key={item.requestId} className="phone-control-row phone-control-row-attention">
              <div className="phone-control-row-text">
                <span className="phone-control-row-title">{item.displayName || 'A phone'} wants to pair</span>
                <span className="phone-control-row-detail">{platformLabel(item.platform)}. Allow it only if you just started pairing on that phone.</span>
              </div>
              <div className="phone-control-row-actions">
                <button type="button" className="primary-button" onClick={() => onConfirm(item.requestId)}>Allow</button>
                <button type="button" className="secondary-button" onClick={() => onDeny(item.requestId)}>Deny</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
