import type { PhoneControlAuditEntry, PhoneControlApprovalPolicy, PhoneControlTransport } from '../../types'

export const TRANSPORT_OPTIONS: readonly { value: PhoneControlTransport; label: string }[] = [
  { value: 'none', label: 'Not chosen' },
  { value: 'local_folder', label: 'A folder my cloud app syncs' },
  { value: 'dropbox', label: 'Dropbox (direct)' },
  { value: 'google_drive', label: 'Google Drive (direct)' },
]

export const APPROVAL_POLICY_OPTIONS: readonly { value: PhoneControlApprovalPolicy; label: string; title: string }[] = [
  { value: 'all', label: 'Approve anything', title: 'A paired phone can approve any action an agent asks about.' },
  { value: 'low_medium_only', label: 'Approve low and medium risk only', title: 'High-risk actions can only be approved on this Mac.' },
  { value: 'none', label: 'View and answer only', title: 'A paired phone can start tasks and answer questions, but cannot approve actions.' },
]

const AUDIT_LABELS: Record<string, string> = {
  pairing_started: 'Pairing started',
  pairing_stopped: 'Pairing stopped',
  pairing_session_closed: 'Pairing closed after too many wrong codes',
  pairing_code_failed: 'Wrong pairing code entered',
  pairing_awaiting_confirmation: 'A phone is waiting for your confirmation',
  pairing_confirmation_expired: 'A pairing confirmation expired',
  pairing_denied: 'Pairing request denied',
  peer_enrolled: 'Device paired',
  peer_auto_enrolled: 'Device paired through folder access',
  peer_revoked: 'Device removed',
  issuer_muted: 'Device muted after repeated bad commands',
  unknown_peer_command: 'Command from an unknown device ignored',
}

export function auditLabel(entry: PhoneControlAuditEntry): string {
  return AUDIT_LABELS[entry.event] ?? entry.event.replace(/_/g, ' ')
}

export function formatClock(timestamp: string | null): string {
  if (!timestamp) return 'never'
  const time = new Date(timestamp)
  if (Number.isNaN(time.getTime())) return 'unknown'
  return time.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

export function formatCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code
}

export function platformLabel(platform: string): string {
  if (platform === 'ios') return 'iPhone or iPad'
  if (platform === 'macos') return 'Mac'
  if (platform === 'android') return 'Android'
  return platform || 'Unknown device'
}
