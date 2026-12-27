// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { PhoneControlSettingsApp } from './PhoneControlSettingsApp'
import type { PhoneControlStatus } from '../types'

let container: HTMLElement
let root: Root
let postMessage: ReturnType<typeof vi.fn>

const STATUS: PhoneControlStatus = {
  state: 'running',
  detail: '',
  settings: { enabled: true, transport: 'local_folder', localFolderPath: '/Users/me/Sync', defaultApprovalPolicy: 'all', trustFolderAccess: false, encryptDocuments: false, dropboxAppKey: '', googleClientId: '' },
  dropbox: { signedIn: false, builtIn: true, usingOwnApp: false, state: 'idle', detail: '' },
  googleDrive: { signedIn: false, hasSecret: false, builtIn: true, usingOwnApp: false, state: 'idle', detail: '' },
  service: { lastError: '', lastPassAt: null, diagnostics: [], encrypted: false, pairing: null, pendingConfirmations: [] },
  peers: [],
  audit: [],
}

function sendStatus(overrides: Partial<PhoneControlStatus> = {}, type: 'init' | 'snapshot' = 'init') {
  act(() => {
    window.basilPhoneControlSettings!.onEvent(
      type === 'init'
        ? { type: 'init', protocolVersion: 1, isLoading: false, status: { ...STATUS, ...overrides } }
        : { type: 'snapshot', isLoading: false, status: { ...STATUS, ...overrides } },
    )
  })
}

function messages(type: string) {
  return postMessage.mock.calls.map(([message]) => message).filter((message) => message.type === type)
}

function click(selector: string) {
  const element = container.querySelector<HTMLElement>(selector)
  expect(element, selector).not.toBeNull()
  act(() => { element!.click() })
}

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('button')).find((candidate) => candidate.textContent?.trim().startsWith(text))
  expect(button, text).toBeDefined()
  return button as HTMLButtonElement
}

beforeEach(() => {
  postMessage = vi.fn()
  window.webkit = { messageHandlers: { basilPhoneControlSettingsBridge: { postMessage } } }
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => { root.render(<PhoneControlSettingsApp />) })
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

describe('PhoneControlSettingsApp', () => {
  it('announces readiness, shows loading, then renders the status', () => {
    expect(messages('reactReady')).toHaveLength(1)
    expect(container.querySelector('.phone-control-status')?.textContent).toBe('Loading Work from Anywhere...')
    sendStatus()
    expect(container.querySelector<HTMLInputElement>('#phone-control-enabled')!.checked).toBe(true)
    expect(container.textContent).toContain('/Users/me/Sync')
    expect(container.textContent).toContain('Status: On')
    expect(container.textContent).toContain('No phone is paired yet.')
  })

  it('shows a load error with a retry that asks again', () => {
    act(() => { window.basilPhoneControlSettings!.onEvent({ type: 'loadError', message: 'Failed to load Work from Anywhere: nope' }) })
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('nope')
    click('.secondary-button')
    expect(messages('reactReady')).toHaveLength(2)
  })

  it('applies a switch optimistically and settles to the confirmed snapshot', () => {
    sendStatus()
    click('#phone-control-encrypt')
    const request = messages('requestUpdateSettings')[0]
    expect(request.patch).toEqual({ encryptDocuments: true })
    expect(container.querySelector<HTMLInputElement>('#phone-control-encrypt')!.checked).toBe(true)
    sendStatus({ settings: { ...STATUS.settings, encryptDocuments: true } }, 'snapshot')
    act(() => { window.basilPhoneControlSettings!.onEvent({ type: 'intentResult', requestId: request.requestId, status: 'success' }) })
    expect(container.querySelector<HTMLInputElement>('#phone-control-encrypt')!.checked).toBe(true)
  })

  it('reverts a failed switch and shows the reason', () => {
    sendStatus()
    click('#phone-control-trust-folder')
    const request = messages('requestUpdateSettings')[0]
    expect(container.querySelector<HTMLInputElement>('#phone-control-trust-folder')!.checked).toBe(true)
    act(() => { window.basilPhoneControlSettings!.onEvent({ type: 'intentResult', requestId: request.requestId, status: 'error', message: 'Failed to save the setting: nope' }) })
    expect(container.querySelector<HTMLInputElement>('#phone-control-trust-folder')!.checked).toBe(false)
    expect(container.querySelector('.phone-control-inline-error')?.textContent).toContain('nope')
  })

  it('warns in plain words about folder access', () => {
    sendStatus()
    expect(container.querySelector('.phone-control-warning')?.textContent).toContain('without a code')
  })

  it('offers pairing, shows the code with spacing, and lets the person stop it', () => {
    sendStatus()
    click('.phone-control-actions .primary-button')
    expect(messages('requestStartPairing')[0].trustLevel).toBe('confirm')
    sendStatus({ service: { ...STATUS.service!, pairing: { trustLevel: 'confirm', code: '123456', expiresAt: '2026-12-26T10:10:00.000Z' } } }, 'snapshot')
    expect(container.querySelector('.phone-control-code')?.textContent).toBe('123 456')
    click('.phone-control-code-card .secondary-button')
    expect(messages('requestStopPairing')).toHaveLength(1)
  })

  it('lists waiting phones with Allow and Deny that carry the pairing request id', () => {
    sendStatus({ service: { ...STATUS.service!, pendingConfirmations: [{ requestId: 'r1', peerId: 'p1', displayName: 'Pat iPhone', platform: 'ios', expiresAt: '2026-12-26T10:05:00.000Z' }] } })
    expect(container.textContent).toContain('Pat iPhone wants to pair')
    act(() => { buttonByText('Allow').click() })
    act(() => { buttonByText('Deny').click() })
    expect(messages('requestConfirmPairing')[0].pairingRequestId).toBe('r1')
    expect(messages('requestDenyPairing')[0].pairingRequestId).toBe('r1')
  })

  it('explains that pairing needs the feature turned on when nothing is running', () => {
    sendStatus({ state: 'off', service: null })
    expect(container.textContent).toContain('Turn Work from Anywhere on')
    expect(Array.from(container.querySelectorAll('button')).some((button) => button.textContent === 'Pair a phone')).toBe(false)
  })

  it('lists paired devices with a Remove button and counts removed ones', () => {
    sendStatus({
      peers: [
        { peerId: 'p0', displayName: 'Old phone', platform: 'ios', pairedAt: '2026-12-01T00:00:00.000Z', revokedAt: null, lastSeenAt: null, approvalPolicy: 'all' },
        { peerId: 'p1', displayName: 'Gone phone', platform: 'ios', pairedAt: null, revokedAt: '2026-12-02T00:00:00.000Z', lastSeenAt: null, approvalPolicy: 'all' },
      ],
    })
    expect(container.textContent).toContain('Old phone')
    expect(container.textContent).not.toContain('Gone phone')
    expect(container.textContent).toContain('1 removed device can no longer connect.')
    act(() => { buttonByText('Remove').click() })
    expect(messages('requestRevokeDevice')[0]).toMatchObject({ peerId: 'p0', displayName: 'Old phone' })
  })

  const NO_BUILTIN_DROPBOX = { signedIn: false, builtIn: false, usingOwnApp: false, state: 'idle' as const, detail: '' }
  const NO_BUILTIN_GOOGLE = { signedIn: false, hasSecret: false, builtIn: false, usingOwnApp: false, state: 'idle' as const, detail: '' }

  it('signs in to Dropbox with one button and no typed settings, and reports a failed sign-in', () => {
    sendStatus({ settings: { ...STATUS.settings, transport: 'dropbox' } })
    expect(buttonByText('Sign in with Dropbox').disabled).toBe(false)
    expect(container.textContent).not.toContain('Connect Dropbox')
    sendStatus({ dropbox: { signedIn: false, builtIn: true, usingOwnApp: false, state: 'failed', detail: 'Dropbox sign-in was not approved' }, settings: { ...STATUS.settings, transport: 'dropbox' } }, 'snapshot')
    expect(container.textContent).toContain('Dropbox sign-in was not approved')
    act(() => { buttonByText('Sign in with Dropbox').click() })
    expect(messages('requestConnectDropbox')).toHaveLength(1)
  })

  it('explains a build with no Dropbox app and keeps sign-in disabled until the person adds their own', () => {
    sendStatus({ settings: { ...STATUS.settings, transport: 'dropbox' }, dropbox: NO_BUILTIN_DROPBOX })
    expect(buttonByText('Sign in with Dropbox').disabled).toBe(true)
    expect(container.textContent).toContain('This build of Basil has no Dropbox app of its own.')
    sendStatus({ settings: { ...STATUS.settings, transport: 'dropbox', dropboxAppKey: 'key1' }, dropbox: { ...NO_BUILTIN_DROPBOX, usingOwnApp: true } }, 'snapshot')
    expect(buttonByText('Sign in with Dropbox').disabled).toBe(false)
  })

  it('saves an edited own app key and disables sign-in until it is saved', () => {
    sendStatus({ settings: { ...STATUS.settings, transport: 'dropbox', dropboxAppKey: 'old' }, dropbox: { ...NO_BUILTIN_DROPBOX, builtIn: true, usingOwnApp: true } })
    const input = container.querySelector<HTMLInputElement>('input[type="text"]')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => { setValue.call(input, ' newkey '); input.dispatchEvent(new Event('input', { bubbles: true })) })
    expect(buttonByText('Sign in with Dropbox').disabled).toBe(true)
    act(() => { buttonByText('Save app key').click() })
    expect(messages('requestUpdateSettings')[0].patch).toEqual({ dropboxAppKey: 'newkey' })
  })

  it('shows a connected Dropbox with a Disconnect action', () => {
    sendStatus({ settings: { ...STATUS.settings, transport: 'dropbox' }, dropbox: { signedIn: true, builtIn: true, usingOwnApp: false, state: 'connected', detail: '' } })
    expect(container.textContent).toContain('Dropbox is connected.')
    act(() => { buttonByText('Disconnect Dropbox').click() })
    expect(messages('requestDisconnectDropbox')).toHaveLength(1)
  })

  it('signs in to Google with one button and no client ID or secret, and reports a failed sign-in', () => {
    sendStatus({ settings: { ...STATUS.settings, transport: 'google_drive' } })
    expect(buttonByText('Sign in with Google').disabled).toBe(false)
    expect(container.textContent).not.toContain('Connect Google Drive')
    sendStatus({ settings: { ...STATUS.settings, transport: 'google_drive' }, googleDrive: { signedIn: false, hasSecret: false, builtIn: true, usingOwnApp: false, state: 'failed', detail: 'Google Drive sign-in was not approved' } }, 'snapshot')
    expect(container.textContent).toContain('Google Drive sign-in was not approved')
    act(() => { buttonByText('Sign in with Google').click() })
    expect(messages('requestConnectGoogleDrive')).toHaveLength(1)
  })

  it('keeps Google sign-in disabled when the build has no Google app or an own app is missing its secret', () => {
    sendStatus({ settings: { ...STATUS.settings, transport: 'google_drive' }, googleDrive: NO_BUILTIN_GOOGLE })
    expect(buttonByText('Sign in with Google').disabled).toBe(true)
    expect(container.textContent).toContain('This build of Basil does not include')
    sendStatus({ settings: { ...STATUS.settings, transport: 'google_drive', googleClientId: 'cid' }, googleDrive: { ...NO_BUILTIN_GOOGLE, builtIn: true, usingOwnApp: true } }, 'snapshot')
    expect(buttonByText('Sign in with Google').disabled).toBe(true)
    expect(container.textContent).toContain('it needs both a client ID and a client secret')
    sendStatus({ settings: { ...STATUS.settings, transport: 'google_drive', googleClientId: 'cid' }, googleDrive: { ...NO_BUILTIN_GOOGLE, hasSecret: true, usingOwnApp: true } }, 'snapshot')
    expect(buttonByText('Sign in with Google').disabled).toBe(false)
  })

  it('sends the Google secret only as a write-only patch, never shows a saved secret, and blocks sign-in until saved', () => {
    sendStatus({ settings: { ...STATUS.settings, transport: 'google_drive', googleClientId: 'cid' }, googleDrive: { signedIn: false, hasSecret: true, builtIn: true, usingOwnApp: true, state: 'idle', detail: '' } })
    const secret = container.querySelector<HTMLInputElement>('input[type="password"]')!
    expect(secret.value).toBe('')
    expect(secret.placeholder).toContain('Saved')
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => { setValue.call(secret, ' new-secret '); secret.dispatchEvent(new Event('input', { bubbles: true })) })
    expect(buttonByText('Sign in with Google').disabled).toBe(true)
    act(() => { buttonByText('Save Google credentials').click() })
    expect(messages('requestUpdateSettings')[0].patch).toEqual({ googleClientSecret: 'new-secret' })
    expect(container.textContent).not.toContain('new-secret')
  })

  it('shows a connected Google Drive with a Disconnect action', () => {
    sendStatus({ settings: { ...STATUS.settings, transport: 'google_drive' }, googleDrive: { signedIn: true, hasSecret: false, builtIn: true, usingOwnApp: false, state: 'connected', detail: '' } })
    expect(container.textContent).toContain('Google Drive is connected.')
    act(() => { buttonByText('Disconnect Google Drive').click() })
    expect(messages('requestDisconnectGoogleDrive')).toHaveLength(1)
  })

  it('surfaces a service error in the status line and lists notices', () => {
    sendStatus({ state: 'error', detail: 'Waiting for the credential vault.', service: { ...STATUS.service!, lastError: 'Storage is unreachable.', diagnostics: ['Key grant could not be removed.'] } })
    expect(container.querySelector('.phone-control-state-error')?.textContent).toContain('Needs attention. Waiting for the credential vault.. Storage is unreachable.')
    expect(container.querySelector('.phone-control-diagnostics')?.textContent).toContain('Key grant could not be removed.')
  })
})
