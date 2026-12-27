import { useState } from 'react'
import DisclosureSection from '@shared/disclosure/DisclosureSection'
import type { PhoneControlSettingsPatch, PhoneControlStatus } from '../../types'

interface PhoneControlGooglePanelProps {
  google: PhoneControlStatus['googleDrive']
  /** The client ID the person saved for their own Google app. Empty when Basil's own app is used. */
  savedClientId: string
  onSaveOwnApp: (patch: PhoneControlSettingsPatch) => void
  onConnect: () => void
  onDisconnect: () => void
}

/** Signing in to Google is one button. The client ID and secret fields are for people who run their own Google app, and stay out of the way. */
export function PhoneControlGooglePanel({ google, savedClientId, onSaveOwnApp, onConnect, onDisconnect }: PhoneControlGooglePanelProps) {
  const [idDraft, setIdDraft] = useState<string | null>(null)
  const [secretDraft, setSecretDraft] = useState<string | null>(null)
  const idValue = idDraft ?? savedClientId
  const idChanged = idDraft !== null && idDraft.trim() !== savedClientId
  const secretChanged = secretDraft !== null && secretDraft.trim() !== ''
  const draftPending = idChanged || secretChanged
  const ownAppReady = savedClientId !== '' && google.hasSecret
  const canSignIn = google.usingOwnApp ? ownAppReady : google.builtIn
  const idleText = canSignIn
    ? 'Google Drive is not connected. Basil only ever sees the files it creates.'
    : google.usingOwnApp
      ? 'Finish your own Google app below: it needs both a client ID and a client secret.'
      : 'This build of Basil does not include Basil\'s Google sign-in, which official releases do. Add your own Google app below to sign in.'

  return (
    <div className="phone-control-field">
      <div className="phone-control-inline">
        {google.signedIn ? (
          <button type="button" className="phone-control-remove-button" onClick={onDisconnect}>Disconnect Google Drive</button>
        ) : (
          <button type="button" className="primary-button" disabled={!canSignIn || draftPending || google.state === 'waiting'} onClick={onConnect}>
            {google.state === 'waiting' ? 'Waiting for Google...' : 'Sign in with Google'}
          </button>
        )}
      </div>
      <p className={google.state === 'failed' ? 'phone-control-state phone-control-state-error' : 'phone-control-hint'} role="status">
        {google.signedIn ? 'Google Drive is connected.' : google.detail || idleText}
      </p>
      <DisclosureSection summary="Use my own Google app" defaultOpen={google.usingOwnApp || !google.builtIn}>
        <label className="phone-control-field">
          Google client ID
          <input type="text" value={idValue} autoComplete="off" spellCheck={false} onChange={(event) => setIdDraft(event.target.value)} />
        </label>
        <label className="phone-control-field">
          Google client secret
          <input
            type="password"
            value={secretDraft ?? ''}
            placeholder={google.hasSecret ? 'Saved. Type to replace it.' : ''}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setSecretDraft(event.target.value)}
          />
        </label>
        <p className="phone-control-hint">Leave the client ID empty to use Basil's Google app.</p>
        <div className="phone-control-inline">
          <button
            type="button"
            className="secondary-button"
            disabled={!draftPending}
            onClick={() => {
              const patch: PhoneControlSettingsPatch = {}
              if (idChanged) patch.googleClientId = (idDraft ?? '').trim()
              if (secretChanged) patch.googleClientSecret = (secretDraft ?? '').trim()
              onSaveOwnApp(patch)
              setIdDraft(null)
              setSecretDraft(null)
            }}
          >
            Save Google credentials
          </button>
        </div>
      </DisclosureSection>
    </div>
  )
}
