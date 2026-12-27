import { useState } from 'react'
import DisclosureSection from '@shared/disclosure/DisclosureSection'
import type { PhoneControlStatus } from '../../types'

interface PhoneControlDropboxPanelProps {
  dropbox: PhoneControlStatus['dropbox']
  /** The app key the person saved for their own Dropbox app. Empty when Basil's own app is used. */
  savedAppKey: string
  onSaveAppKey: (appKey: string) => void
  onConnect: () => void
  onDisconnect: () => void
}

/** Signing in to Dropbox is one button. The app key field is for people who run their own Dropbox app, and stays out of the way. */
export function PhoneControlDropboxPanel({ dropbox, savedAppKey, onSaveAppKey, onConnect, onDisconnect }: PhoneControlDropboxPanelProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const value = draft ?? savedAppKey
  const changed = draft !== null && draft.trim() !== savedAppKey
  const canSignIn = dropbox.builtIn || savedAppKey !== ''
  const idleText = canSignIn
    ? 'Dropbox is not connected. Basil only ever sees its own app folder.'
    : 'This build of Basil has no Dropbox app of its own. Add your own Dropbox app below to sign in.'

  return (
    <div className="phone-control-field">
      <div className="phone-control-inline">
        {dropbox.signedIn ? (
          <button type="button" className="phone-control-remove-button" onClick={onDisconnect}>Disconnect Dropbox</button>
        ) : (
          <button type="button" className="primary-button" disabled={!canSignIn || changed || dropbox.state === 'waiting'} onClick={onConnect}>
            {dropbox.state === 'waiting' ? 'Waiting for Dropbox...' : 'Sign in with Dropbox'}
          </button>
        )}
      </div>
      <p className={dropbox.state === 'failed' ? 'phone-control-state phone-control-state-error' : 'phone-control-hint'} role="status">
        {dropbox.signedIn ? 'Dropbox is connected.' : dropbox.detail || idleText}
      </p>
      <DisclosureSection summary="Use my own Dropbox app" defaultOpen={dropbox.usingOwnApp || !dropbox.builtIn}>
        <label className="phone-control-field">
          Dropbox app key
          <input type="text" value={value} autoComplete="off" spellCheck={false} onChange={(event) => setDraft(event.target.value)} />
        </label>
        <p className="phone-control-hint">Leave this empty to use Basil's Dropbox app.</p>
        <div className="phone-control-inline">
          <button
            type="button"
            className="secondary-button"
            disabled={!changed}
            onClick={() => {
              onSaveAppKey((draft ?? '').trim())
              setDraft(null)
            }}
          >
            Save app key
          </button>
        </div>
      </DisclosureSection>
    </div>
  )
}
