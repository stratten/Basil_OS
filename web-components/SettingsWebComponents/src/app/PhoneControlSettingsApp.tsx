import { useEffect, useRef, useState } from 'react'
import { Switch } from '@shared/inputs/Switch'
import TokenizedSelect from '@shared/inputs/TokenizedSelect'
import { PhoneControlDevices } from '../components/phoneControl/PhoneControlDevices'
import { PhoneControlPairingCard } from '../components/phoneControl/PhoneControlPairingCard'
import { APPROVAL_POLICY_OPTIONS, TRANSPORT_OPTIONS } from '../components/phoneControl/phoneControlFormat'
import {
  notifyPhoneControlSettingsReady,
  onPhoneControlEvent,
  requestChoosePhoneControlFolder,
  requestConfirmPhonePairing,
  requestConnectDropbox,
  requestConnectGoogleDrive,
  requestDenyPhonePairing,
  requestDisconnectDropbox,
  requestDisconnectGoogleDrive,
  requestRevokePhoneDevice,
  requestStartPhonePairing,
  requestStopPhonePairing,
  requestUpdatePhoneControlSettings,
} from '../services/phoneControlBridge'
import type { PhoneControlSettings, PhoneControlSettingsPatch, PhoneControlStatus } from '../types'

const STATE_LABELS: Record<PhoneControlStatus['state'], string> = {
  off: 'Off',
  running: 'On',
  error: 'Needs attention',
}

export function PhoneControlSettingsApp() {
  const [status, setStatus] = useState<PhoneControlStatus | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [requestError, setRequestError] = useState<string | null>(null)
  const [pendingPatches, setPendingPatches] = useState<Record<string, PhoneControlSettingsPatch>>({})
  const [appKeyDraft, setAppKeyDraft] = useState<string | null>(null)
  const [googleIdDraft, setGoogleIdDraft] = useState<string | null>(null)
  const [googleSecretDraft, setGoogleSecretDraft] = useState<string | null>(null)
  const inFlight = useRef(new Set<string>())

  useEffect(() => {
    const unsubscribe = onPhoneControlEvent((event) => {
      if (event.type === 'init' || event.type === 'snapshot') {
        setStatus(event.status)
        setLoadError(null)
        return
      }
      if (event.type === 'loadError') {
        setLoadError(event.message)
        return
      }
      if (event.type === 'intentResult' && inFlight.current.delete(event.requestId)) {
        setPendingPatches(({ [event.requestId]: _settled, ...rest }) => rest)
        if (event.status === 'error') setRequestError(event.message ?? 'That did not work.')
      }
    })
    notifyPhoneControlSettingsReady()
    return unsubscribe
  }, [])

  function submit(id: string, patch?: PhoneControlSettingsPatch): string {
    setRequestError(null)
    inFlight.current.add(id)
    if (patch) setPendingPatches((current) => ({ ...current, [id]: patch }))
    return id
  }

  function update(patch: PhoneControlSettingsPatch) {
    submit(requestUpdatePhoneControlSettings(patch), patch)
  }

  if (!status && !loadError) {
    return <p className="phone-control-status" role="status">Loading Phone Control...</p>
  }
  if (loadError || !status) {
    return (
      <div className="phone-control-error">
        <p role="alert">{loadError}</p>
        <button type="button" className="secondary-button" onClick={() => notifyPhoneControlSettingsReady()}>Retry</button>
      </div>
    )
  }

  const settings: PhoneControlSettings = Object.values(pendingPatches).reduce<PhoneControlSettings>((merged, patch) => ({ ...merged, ...patch }), status.settings)
  const service = status.service
  const dropbox = status.dropbox
  const appKeyValue = appKeyDraft ?? settings.dropboxAppKey
  const appKeyChanged = appKeyDraft !== null && appKeyDraft.trim() !== status.settings.dropboxAppKey
  const google = status.googleDrive
  const googleIdValue = googleIdDraft ?? settings.googleClientId
  const googleIdChanged = googleIdDraft !== null && googleIdDraft.trim() !== status.settings.googleClientId
  const googleSecretChanged = googleSecretDraft !== null && googleSecretDraft.trim() !== ''
  const googleDraftPending = googleIdChanged || googleSecretChanged

  return (
    <div className="phone-control-shell">
      <section className="phone-control-section" aria-labelledby="phone-control-heading">
        <h2 id="phone-control-heading">Phone Control</h2>
        <p className="phone-control-intro">
          See your agent tasks on your phone, answer their questions, approve actions, and start new tasks while this Mac does the work. Basil shares small signed files through storage you already own. Nothing goes to a Basil server.
        </p>
        <Switch
          id="phone-control-enabled"
          label="Let my phone see and control agent tasks"
          checked={settings.enabled}
          onChange={(enabled) => update({ enabled })}
        />
        <p className={status.state === 'error' ? 'phone-control-state phone-control-state-error' : 'phone-control-state'} role="status">
          Status: {STATE_LABELS[status.state]}
          {status.detail ? `. ${status.detail}` : ''}
          {service?.lastError ? `. ${service.lastError}` : ''}
        </p>
      </section>

      <section className="phone-control-section" aria-labelledby="phone-control-storage-heading">
        <h2 id="phone-control-storage-heading">Shared storage</h2>
        <p className="phone-control-hint">Your Mac and your phone meet in a folder only you can open. Basil never stores anything you cannot see there.</p>
        <label className="phone-control-field">
          Where Basil shares files
          <TokenizedSelect
            value={settings.transport}
            options={TRANSPORT_OPTIONS}
            ariaLabel="Where Basil shares files"
            onValueChange={(transport) => update({ transport })}
          />
        </label>
        {settings.transport === 'local_folder' && (
          <div className="phone-control-field">
            <span>Folder</span>
            <div className="phone-control-inline">
              <code className="phone-control-path">{settings.localFolderPath || 'No folder chosen'}</code>
              <button type="button" className="secondary-button" onClick={() => submit(requestChoosePhoneControlFolder())}>Choose folder...</button>
            </div>
            <p className="phone-control-hint">Pick a folder inside iCloud Drive, Dropbox, or Google Drive on this Mac. Your phone reads the same folder through the same service.</p>
          </div>
        )}
        {settings.transport === 'dropbox' && (
          <div className="phone-control-field">
            <label className="phone-control-field">
              Dropbox app key
              <input
                type="text"
                value={appKeyValue}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setAppKeyDraft(event.target.value)}
              />
            </label>
            <div className="phone-control-inline">
              <button
                type="button"
                className="secondary-button"
                disabled={!appKeyChanged}
                onClick={() => {
                  update({ dropboxAppKey: (appKeyDraft ?? '').trim() })
                  setAppKeyDraft(null)
                }}
              >
                Save app key
              </button>
              {dropbox.signedIn ? (
                <button type="button" className="phone-control-remove-button" onClick={() => submit(requestDisconnectDropbox())}>Disconnect Dropbox</button>
              ) : (
                <button
                  type="button"
                  className="primary-button"
                  disabled={!status.settings.dropboxAppKey || appKeyChanged || dropbox.state === 'waiting'}
                  onClick={() => submit(requestConnectDropbox())}
                >
                  {dropbox.state === 'waiting' ? 'Waiting for Dropbox...' : 'Connect Dropbox'}
                </button>
              )}
            </div>
            <p className={dropbox.state === 'failed' ? 'phone-control-state phone-control-state-error' : 'phone-control-hint'} role="status">
              {dropbox.signedIn ? 'Dropbox is connected.' : dropbox.detail || 'Dropbox is not connected. Basil only ever sees its own app folder.'}
            </p>
          </div>
        )}
        {settings.transport === 'google_drive' && (
          <div className="phone-control-field">
            <label className="phone-control-field">
              Google client ID
              <input
                type="text"
                value={googleIdValue}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setGoogleIdDraft(event.target.value)}
              />
            </label>
            <label className="phone-control-field">
              Google client secret
              <input
                type="password"
                value={googleSecretDraft ?? ''}
                placeholder={google.hasSecret ? 'Saved. Type to replace it.' : ''}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setGoogleSecretDraft(event.target.value)}
              />
            </label>
            <div className="phone-control-inline">
              <button
                type="button"
                className="secondary-button"
                disabled={!googleDraftPending}
                onClick={() => {
                  const patch: PhoneControlSettingsPatch = {}
                  if (googleIdChanged) patch.googleClientId = (googleIdDraft ?? '').trim()
                  if (googleSecretChanged) patch.googleClientSecret = (googleSecretDraft ?? '').trim()
                  update(patch)
                  setGoogleIdDraft(null)
                  setGoogleSecretDraft(null)
                }}
              >
                Save Google credentials
              </button>
              {google.signedIn ? (
                <button type="button" className="phone-control-remove-button" onClick={() => submit(requestDisconnectGoogleDrive())}>Disconnect Google Drive</button>
              ) : (
                <button
                  type="button"
                  className="primary-button"
                  disabled={!status.settings.googleClientId || !google.hasSecret || googleDraftPending || google.state === 'waiting'}
                  onClick={() => submit(requestConnectGoogleDrive())}
                >
                  {google.state === 'waiting' ? 'Waiting for Google...' : 'Connect Google Drive'}
                </button>
              )}
            </div>
            <p className={google.state === 'failed' ? 'phone-control-state phone-control-state-error' : 'phone-control-hint'} role="status">
              {google.signedIn ? 'Google Drive is connected.' : google.detail || 'Google Drive is not connected. Basil only ever sees the files it creates.'}
            </p>
          </div>
        )}
      </section>

      <section className="phone-control-section" aria-labelledby="phone-control-pairing-heading">
        <h2 id="phone-control-pairing-heading">Pair a phone</h2>
        <PhoneControlPairingCard
          service={service}
          trustFolderAccess={settings.trustFolderAccess}
          onStart={() => submit(requestStartPhonePairing('confirm'))}
          onStop={() => submit(requestStopPhonePairing())}
          onConfirm={(pairingRequestId) => submit(requestConfirmPhonePairing(pairingRequestId))}
          onDeny={(pairingRequestId) => submit(requestDenyPhonePairing(pairingRequestId))}
        />
      </section>

      <section className="phone-control-section" aria-labelledby="phone-control-trust-heading">
        <h2 id="phone-control-trust-heading">Trust and privacy</h2>
        <label className="phone-control-field">
          What a paired phone may approve
          <TokenizedSelect
            value={settings.defaultApprovalPolicy}
            options={APPROVAL_POLICY_OPTIONS}
            ariaLabel="What a paired phone may approve"
            onValueChange={(defaultApprovalPolicy) => update({ defaultApprovalPolicy })}
          />
        </label>
        <Switch
          id="phone-control-encrypt"
          label="Encrypt documents in shared storage"
          checked={settings.encryptDocuments}
          onChange={(encryptDocuments) => update({ encryptDocuments })}
        />
        <p className="phone-control-hint">Without this, task titles and summaries are readable by anyone who can open the shared folder, though only signed commands from paired phones are ever obeyed. With it, each paired phone is given its own key to read them.</p>
        <Switch
          id="phone-control-trust-folder"
          label="Trust anyone with access to this folder"
          checked={settings.trustFolderAccess}
          onChange={(trustFolderAccess) => update({ trustFolderAccess })}
        />
        <p className="phone-control-warning">
          When this is on, any phone that can open the shared folder, including anyone who signs in to the cloud account, can enroll itself without a code and then control your agents. Leave it off unless you understand that.
        </p>
      </section>

      <section className="phone-control-section" aria-labelledby="phone-control-devices-heading">
        <h2 id="phone-control-devices-heading">Paired devices</h2>
        <PhoneControlDevices
          peers={status.peers}
          audit={status.audit}
          onRevoke={(peer) => submit(requestRevokePhoneDevice(peer.peerId, peer.displayName))}
        />
        {service && service.diagnostics.length > 0 && (
          <ul className="phone-control-diagnostics" aria-label="Notices">
            {service.diagnostics.map((line) => <li key={line}>{line}</li>)}
          </ul>
        )}
      </section>

      {requestError && <p className="phone-control-inline-error" role="alert">{requestError}</p>}
    </div>
  )
}
