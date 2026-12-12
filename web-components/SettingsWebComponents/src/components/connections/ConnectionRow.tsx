import { useEffect, useState } from 'react'
import ExecutionDisclosureChevron from '@shared/disclosure/ExecutionDisclosureChevron'
import PresenceRegion from '@shared/motion/PresenceRegion'
import { InlineDeleteConfirm } from '@shared/dialogs/InlineDeleteConfirm'
import TokenizedSelect from '@shared/inputs/TokenizedSelect'
import { formatTimestampForDisplay } from '@shared/format/timestampDisplay'
import { useDateDisplayPreferences } from '@shared/format/dateDisplayStore'
import {
  requestCheckConnectionStatus,
  requestChooseConnectionIconFile,
  requestClearConnectionIcon,
  requestDeleteConnection,
  requestReconnectConnection,
  requestRefreshTools,
  requestReplaceConnectionToken,
  requestSetConnectionIcon,
  requestSetGmailTransport,
  requestUpdateConnectionMetadata,
  requestUpdatePolicy,
} from '../../services/connections/connectionsBridge'
import type { GmailTransport, MCPConnection } from '../../types'
import { GmailTransportToggle, gmailTransportSummary } from '../GmailTransportToggle'
import { ConnectionIcon } from './ConnectionIcon'
import { LocalServerPanel } from '../localServer/LocalServerPanel'
import { useAfterRequest } from '../useAfterRequest'

interface ConnectionRowProps {
  connection: MCPConnection
  pendingId: string | null
  onTrackRequest: (id: string) => void
  onTrackPolicyRequest?: (id: string) => void
  gmailTransport?: GmailTransport
  gmailTransportPinnedByEnvironment?: boolean
}

const POLICY_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'always_allow', label: 'Always allow' },
  { id: 'always_ask', label: 'Always ask' },
  { id: 'never_allow', label: 'Never allow' },
]

function statusLabel(status: string | null): string {
  switch (status) {
    case 'healthy':
      return 'Healthy'
    case 'needs_reconnect':
      return 'Needs reconnect'
    case 'token_unavailable':
      return 'Token unavailable'
    case 'error':
      return 'Status check failed'
    default:
      return 'Status not checked yet'
  }
}

function statusClassName(status: string | null): string {
  if (status === 'healthy') return 'connections-row-status connections-row-status-healthy'
  if (status === 'needs_reconnect' || status === 'token_unavailable' || status === 'error') {
    return 'connections-row-status connections-row-status-error'
  }
  return 'connections-row-status connections-row-status-unknown'
}

function requiresReconnect(status: string | null): boolean {
  return status === 'needs_reconnect' || status === 'token_unavailable'
}

export function ConnectionRow({
  connection,
  pendingId,
  onTrackRequest,
  onTrackPolicyRequest,
  gmailTransport,
  gmailTransportPinnedByEnvironment = false,
}: ConnectionRowProps) {
  const dateDisplay = useDateDisplayPreferences()
  const isGmail = gmailTransport !== undefined && connection.serverUrl.includes('gmailmcp.googleapis.com')
  const [editedTransport, setEditedTransport] = useState<GmailTransport>(gmailTransport ?? 'direct')
  const runAfterRequest = useAfterRequest(pendingId)
  const [isExpanded, setIsExpanded] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [editedName, setEditedName] = useState(connection.friendlyName)
  const [editedDescription, setEditedDescription] = useState(connection.description ?? '')
  const [iconAddress, setIconAddress] = useState('')
  const [isReplacingToken, setIsReplacingToken] = useState(false)
  const [isConfirmingRemoval, setIsConfirmingRemoval] = useState(false)
  const [replacementToken, setReplacementToken] = useState('')
  const [policyDrafts, setPolicyDrafts] = useState<Record<string, string>>({})
  const disabled = pendingId !== null

  useEffect(() => {
    setPolicyDrafts({})
  }, [connection.tools])
  const needsReconnect = requiresReconnect(connection.lastConnectionStatus)
  const trimmedReplacementToken = replacementToken.trim()
  const trimmedIconAddress = iconAddress.trim()

  function setIcon() {
    if (trimmedIconAddress.length === 0) return
    onTrackRequest(requestSetConnectionIcon(connection.id, trimmedIconAddress))
    setIconAddress('')
  }

  function beginEditing() {
    setIconAddress('')
    setEditedName(connection.friendlyName)
    setEditedDescription(connection.description ?? '')
    setEditedTransport(gmailTransport ?? 'direct')
    setIsEditing(true)
  }

  function saveEditing() {
    const trimmedName = editedName.trim()
    if (trimmedName.length === 0) return
    const metadataRequestId = requestUpdateConnectionMetadata(connection.id, trimmedName, editedDescription.trim())
    onTrackRequest(metadataRequestId)
    if (isGmail && !gmailTransportPinnedByEnvironment && editedTransport !== gmailTransport) {
      const chosenTransport = editedTransport
      runAfterRequest(metadataRequestId, () => onTrackRequest(requestSetGmailTransport(chosenTransport)))
    }
    setIsEditing(false)
  }

  function reconnect() {
    if (connection.authKind === 'manual_token') {
      setReplacementToken('')
      setIsReplacingToken(true)
      return
    }
    if (connection.authKind === 'local') {
      // A local server has nothing to sign in to; reconnecting means starting the program again.
      onTrackRequest(requestRefreshTools(connection.id))
      return
    }
    onTrackRequest(requestReconnectConnection(connection.id))
  }

  function confirmRemoval() {
    const removalRequestId = requestDeleteConnection(connection.id)
    onTrackRequest(removalRequestId)
    // The row disappears when the connection is removed. If the removal fails the row stays, so the question closes and the failure is reported where the other row actions report theirs.
    runAfterRequest(removalRequestId, () => setIsConfirmingRemoval(false))
  }

  function cancelTokenReplacement() {
    setReplacementToken('')
    setIsReplacingToken(false)
  }

  function saveReplacementToken() {
    if (trimmedReplacementToken.length === 0) return
    onTrackRequest(requestReplaceConnectionToken(connection.id, trimmedReplacementToken))
    setReplacementToken('')
    setIsReplacingToken(false)
  }

  return (
    <div className="connections-row">
      <div className="connections-row-summary">
        <button
          type="button"
          className="connections-row-expand"
          aria-expanded={isExpanded}
          aria-label={isExpanded ? 'Collapse tool policies' : 'Expand tool policies'}
          onClick={() => setIsExpanded((current) => !current)}
        >
          <ExecutionDisclosureChevron expanded={isExpanded} color="var(--text-secondary)" />
        </button>

        <ConnectionIcon serverUrl={connection.serverUrl} iconDataUrl={connection.serverIconDataUrl} />

        <div className="connections-row-body">
          {isEditing ? (
            <div className="connections-row-edit-fields">
              <input
                type="text"
                className="connections-row-edit-name"
                value={editedName}
                disabled={disabled}
                onChange={(event) => setEditedName(event.target.value)}
              />
              <input
                type="text"
                className="connections-row-edit-description"
                placeholder="Description or workspace context"
                value={editedDescription}
                disabled={disabled}
                onChange={(event) => setEditedDescription(event.target.value)}
              />
              <div className="connections-row-icon-edit">
                <input
                  type="text"
                  className="connections-row-icon-edit-address"
                  aria-label={`Icon address for ${connection.friendlyName}`}
                  placeholder="Icon address, for example https://example.com/icon.png"
                  value={iconAddress}
                  disabled={disabled}
                  onChange={(event) => setIconAddress(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      setIcon()
                    }
                  }}
                />
                <button type="button" className="connections-row-action-button" disabled={disabled || trimmedIconAddress.length === 0} onClick={setIcon}>Set Icon</button>
                <button
                  type="button"
                  className="connections-row-action-button"
                  disabled={disabled}
                  onClick={() => onTrackRequest(requestChooseConnectionIconFile(connection.id))}
                >
                  Choose Image…
                </button>
                {connection.customIconDataUrl && (
                  <button
                    type="button"
                    className="connections-row-action-button"
                    disabled={disabled}
                    onClick={() => onTrackRequest(requestClearConnectionIcon(connection.id))}
                  >
                    Remove Icon
                  </button>
                )}
                <p className="connections-row-icon-edit-hint">Basil downloads the image once from an https address, or shrinks a file you choose, checks it, and keeps it on this Mac. Basil does not look for one itself.</p>
              </div>
              {isGmail && (
                <GmailTransportToggle
                  value={editedTransport}
                  pinnedByEnvironment={gmailTransportPinnedByEnvironment}
                  disabled={disabled}
                  onChange={setEditedTransport}
                />
              )}
            </div>
          ) : (
            <>
              <p className="connections-row-name">{connection.friendlyName}</p>
              {connection.description && <p className="connections-row-description">{connection.description}</p>}
              <p className="connections-row-url">{connection.authKind === 'local' ? 'Runs on this Mac' : connection.serverUrl}</p>
              <p className={statusClassName(connection.lastConnectionStatus)}>
                <span className="connections-row-status-dot" />
                {statusLabel(connection.lastConnectionStatus)}
                {connection.lastConnectionCheckAt && (
                  <span className="connections-row-status-checked-at">Checked {formatTimestampForDisplay(connection.lastConnectionCheckAt, dateDisplay)}</span>
                )}
                {connection.lastSuccessfulUseAt && (
                  <span className="connections-row-status-checked-at">Last used successfully {formatTimestampForDisplay(connection.lastSuccessfulUseAt, dateDisplay)}</span>
                )}
                {isGmail && (
                  <span className="connections-row-transport">{gmailTransportSummary(gmailTransport ?? 'direct', gmailTransportPinnedByEnvironment)}</span>
                )}
              </p>
              {connection.localServer && (
                <LocalServerPanel
                  connectionId={connection.id}
                  localServer={connection.localServer}
                  disabled={disabled}
                  onTrackRequest={onTrackRequest}
                  toolCount={connection.tools.length}
                />
              )}
              {isReplacingToken && (
                <input
                  type="password"
                  className="connections-row-edit-token"
                  aria-label={`New bearer token for ${connection.friendlyName}`}
                  placeholder="Paste a new bearer token"
                  value={replacementToken}
                  disabled={disabled}
                  onChange={(event) => setReplacementToken(event.target.value)}
                />
              )}
            </>
          )}
        </div>

        <div className="connections-row-actions">
          {isEditing ? (
            <>
              <button type="button" className="connections-row-action-button" disabled={disabled} onClick={() => setIsEditing(false)}>Cancel</button>
              <button type="button" className="connections-row-action-button connections-row-action-primary" disabled={disabled || editedName.trim().length === 0} onClick={saveEditing}>Save</button>
            </>
          ) : isReplacingToken ? (
            <>
              <button type="button" className="connections-row-action-button" disabled={disabled} onClick={cancelTokenReplacement}>Cancel</button>
              <button
                type="button"
                className="connections-row-action-button connections-row-action-primary"
                disabled={disabled || trimmedReplacementToken.length === 0}
                onClick={saveReplacementToken}
              >
                Save Token
              </button>
            </>
          ) : (
            <>
              <button type="button" className="connections-row-action-button" disabled={disabled} onClick={beginEditing}>Edit</button>
              {needsReconnect ? (
                <button
                  type="button"
                  className="connections-row-action-button connections-row-action-primary"
                  disabled={disabled}
                  onClick={reconnect}
                >
                  Reconnect
                </button>
              ) : (
                <button
                  type="button"
                  className="connections-row-action-button"
                  disabled={disabled}
                  onClick={() => onTrackRequest(requestCheckConnectionStatus(connection.id))}
                >
                  Check Status
                </button>
              )}
              <button
                type="button"
                className="connections-row-action-button"
                disabled={disabled}
                onClick={() => onTrackRequest(requestRefreshTools(connection.id))}
              >
                Refresh Tools
              </button>
              <button
                type="button"
                className="connections-row-action-button connections-row-action-danger"
                disabled={disabled}
                onClick={() => setIsConfirmingRemoval(true)}
              >
                Remove
              </button>
            </>
          )}
        </div>
      </div>

      {isConfirmingRemoval && (
        <InlineDeleteConfirm
          className="connections-row-remove-confirm"
          label={`Remove ${connection.friendlyName}? Basil will no longer be able to use this connection's tools. You can add it again later.`}
          ariaLabel={`Remove ${connection.friendlyName}?`}
          confirmLabel="Remove"
          busyLabel="Removing..."
          busy={disabled}
          onCancel={() => setIsConfirmingRemoval(false)}
          onConfirm={confirmRemoval}
        />
      )}

      <PresenceRegion visible={isExpanded} className="basil-presence" settleWithoutTransition>
        <div className="connections-row-tools">
          {connection.tools.length === 0 ? (
            <p className="connections-row-tools-empty">No tools cached yet. Click "Refresh Tools" to fetch the live catalog from the server.</p>
          ) : (
            connection.tools.map((tool) => {
              const policy = policyDrafts[tool.name] ?? tool.policy
              return (
              <div key={tool.name} className="connections-tool-row" data-policy={policy}>
                <div className="connections-tool-row-body">
                  <span className="connections-tool-row-name">
                    {tool.name}
                    {tool.isReadOnlyHint && <span className="connections-tool-row-readonly-badge">read-only</span>}
                  </span>
                  {tool.description && <span className="connections-tool-row-description">{tool.description}</span>}
                </div>
                <TokenizedSelect
                  className="connections-tool-row-policy"
                  value={policy}
                  ariaLabel={`Policy for ${tool.name}`}
                  onValueChange={(nextPolicy) => {
                    setPolicyDrafts((drafts) => ({ ...drafts, [tool.name]: nextPolicy }))
                    const trackPolicy = onTrackPolicyRequest ?? onTrackRequest
                    trackPolicy(requestUpdatePolicy(connection.id, tool.name, nextPolicy))
                  }}
                  options={POLICY_OPTIONS.map((option) => ({ value: option.id, label: option.label }))}
                />
              </div>
              )
            })
          )}
        </div>
      </PresenceRegion>
    </div>
  )
}
