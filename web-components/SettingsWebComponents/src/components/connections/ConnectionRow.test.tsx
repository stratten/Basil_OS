// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ConnectionRow } from './ConnectionRow'
import { applyHostDateDisplayPreferences } from '@shared/format/dateDisplayStore'
import type { MCPConnection } from '../../types'

let container: HTMLElement
let root: Root
let postMessage: ReturnType<typeof vi.fn>
let onTrackRequest: (id: string) => void

const CONNECTION: MCPConnection = {
  id: 'conn-1',
  friendlyName: 'GitHub',
  description: 'Work account',
  serverUrl: 'https://api.githubcopilot.com/mcp',
  enabled: true,
  registeredAt: '2026-01-01T00:00:00Z',
  lastToolRefreshAt: null,
  lastConnectionCheckAt: '2026-01-02T00:00:00Z',
  lastConnectionStatus: 'healthy',
  lastConnectionStatusMessage: 'OK',
  serverName: 'github-mcp',
  serverInstructions: null,
  authKind: 'github_device',
  tools: [
    { name: 'create_issue', description: 'Create a GitHub issue', isReadOnlyHint: false, policy: 'always_ask' },
    { name: 'list_issues', description: 'List issues', isReadOnlyHint: true, policy: 'always_allow' },
  ],
}

function render(connection: MCPConnection, pendingId: string | null = null) {
  act(() => { root.render(<ConnectionRow connection={connection} pendingId={pendingId} onTrackRequest={onTrackRequest} />) })
}

beforeEach(() => {
  postMessage = vi.fn()
  onTrackRequest = vi.fn<(id: string) => void>()
  window.webkit = { messageHandlers: { basilConnectionsSettingsBridge: { postMessage } } }
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  applyHostDateDisplayPreferences(undefined)
  act(() => { root.unmount() })
  container.remove()
})

describe('ConnectionRow', () => {
  it('renders a healthy status badge', () => {
    render(CONNECTION)
    expect(container.querySelector('.connections-row-status-healthy')?.textContent).toContain('Healthy')
  })

  it('shows the check and last successful use in local time on the status line, with the Gmail mechanism beside them', () => {
    const pad = (n: number) => String(n).padStart(2, '0')
    const local = (iso: string) => {
      const d = new Date(iso)
      const h = d.getHours()
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${h % 12 || 12}:${pad(d.getMinutes())} ${h >= 12 ? 'PM' : 'AM'}`
    }
    act(() => applyHostDateDisplayPreferences({ style: 'absolute', dateFormat: 'ymd_numeric', timeFormat: '12h' }))
    act(() => {
      root.render(
        <ConnectionRow
          connection={{ ...CONNECTION, serverUrl: 'https://gmailmcp.googleapis.com/mcp/v1', lastConnectionCheckAt: '2026-10-28T19:34:26Z', lastSuccessfulUseAt: '2026-10-28T20:10:00Z' }}
          pendingId={null}
          onTrackRequest={onTrackRequest}
          gmailTransport="direct"
        />,
      )
    })
    const status = container.querySelector('.connections-row-status')!
    const text = status.textContent ?? ''
    expect(text).toContain(`Checked ${local('2026-10-28T19:34:26Z')}`)
    expect(text).toContain(`Last used successfully ${local('2026-10-28T20:10:00Z')}`)
    expect(text).not.toContain('2026-10-28T')
    expect(status.querySelector('.connections-row-transport')?.textContent).toBe('Connects through the Gmail API.')
  })

  it('omits the last-used time when the connection has never been used successfully', () => {
    render({ ...CONNECTION, lastSuccessfulUseAt: null })
    expect(container.querySelector('.connections-row-status')?.textContent).not.toContain('Last used')
  })

  it('expands to show tool policies and collapses again', () => {
    render(CONNECTION)
    expect(container.querySelector('.connections-row-tools')).toBeNull()
    act(() => { container.querySelector<HTMLButtonElement>('.connections-row-expand')!.click() })
    expect(container.querySelectorAll('.connections-tool-row')).toHaveLength(2)
    act(() => { container.querySelector<HTMLButtonElement>('.connections-row-expand')!.click() })
    expect(container.querySelector('.connections-row-tools')).toBeNull()
  })

  it('marks each tool row with its policy so the list can be color coded', () => {
    render(CONNECTION)
    act(() => { container.querySelector<HTMLButtonElement>('.connections-row-expand')!.click() })
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.connections-tool-row'))
    expect(rows.map((row) => row.dataset.policy)).toEqual(['always_ask', 'always_allow'])
  })

  it('recolors a tool row as soon as its policy is changed', () => {
    render(CONNECTION)
    act(() => { container.querySelector<HTMLButtonElement>('.connections-row-expand')!.click() })
    act(() => { container.querySelector<HTMLButtonElement>('.connections-tool-row-policy')!.click() })
    const neverAllowOption = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find((option) => option.textContent === 'Never allow')!
    act(() => { neverAllowOption.click() })
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.connections-tool-row'))
    expect(rows.map((row) => row.dataset.policy)).toEqual(['never_allow', 'always_allow'])
  })

  it('dispatches requestUpdatePolicy when a tool policy changes', () => {
    render(CONNECTION)
    act(() => { container.querySelector<HTMLButtonElement>('.connections-row-expand')!.click() })
    const select = container.querySelector<HTMLButtonElement>('.connections-tool-row-policy')!
    act(() => { select.click() })
    const neverAllowOption = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find((option) => option.textContent === 'Never allow')!
    act(() => { neverAllowOption.click() })
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestUpdatePolicy', connectionId: 'conn-1', toolName: 'create_issue', policy: 'never_allow' }))
  })

  it('keeps tool policies interactive and shows the chosen policy while another request is pending', () => {
    render(CONNECTION, 'other-request')
    act(() => { container.querySelector<HTMLButtonElement>('.connections-row-expand')!.click() })
    const select = container.querySelector<HTMLButtonElement>('.connections-tool-row-policy')!
    expect(select.disabled).toBe(false)
    act(() => { select.click() })
    const neverAllowOption = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find((option) => option.textContent === 'Never allow')!
    act(() => { neverAllowOption.click() })
    expect(container.querySelector<HTMLButtonElement>('.connections-tool-row-policy')!.textContent).toContain('Never allow')
    expect(onTrackRequest).toHaveBeenCalledTimes(1)
  })

  it('routes policy requests through the non-blocking tracker and returns to the snapshot value', () => {
    const onTrackPolicyRequest = vi.fn<(id: string) => void>()
    act(() => { root.render(<ConnectionRow connection={CONNECTION} pendingId={null} onTrackRequest={onTrackRequest} onTrackPolicyRequest={onTrackPolicyRequest} />) })
    act(() => { container.querySelector<HTMLButtonElement>('.connections-row-expand')!.click() })
    act(() => { container.querySelector<HTMLButtonElement>('.connections-tool-row-policy')!.click() })
    const neverAllowOption = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find((option) => option.textContent === 'Never allow')!
    act(() => { neverAllowOption.click() })
    expect(onTrackPolicyRequest).toHaveBeenCalledTimes(1)
    expect(onTrackRequest).not.toHaveBeenCalled()
    act(() => { root.render(<ConnectionRow connection={{ ...CONNECTION, tools: [...CONNECTION.tools] }} pendingId={null} onTrackRequest={onTrackRequest} onTrackPolicyRequest={onTrackPolicyRequest} />) })
    expect(container.querySelector<HTMLButtonElement>('.connections-tool-row-policy')!.textContent).toContain('Always ask')
  })

  describe('removing a connection', () => {
    const askToRemove = () => act(() => { container.querySelector<HTMLButtonElement>('.connections-row-action-danger')!.click() })
    const confirmButton = () => container.querySelector<HTMLButtonElement>('.inline-delete-confirm__btn--danger')
    const cancelButton = () => container.querySelector<HTMLButtonElement>('.inline-delete-confirm__btn:not(.inline-delete-confirm__btn--danger)')

    it('asks inside the row and sends nothing until the removal is confirmed', () => {
      render(CONNECTION)
      expect(container.querySelector('.inline-delete-confirm')).toBeNull()

      askToRemove()

      const question = container.querySelector('.inline-delete-confirm')
      expect(question?.textContent).toContain('Remove GitHub?')
      expect(question?.getAttribute('role')).toBe('alertdialog')
      expect(postMessage).not.toHaveBeenCalled()
      expect(onTrackRequest).not.toHaveBeenCalled()
    })

    it('sends requestDeleteConnection and tracks it when Remove is confirmed', () => {
      render(CONNECTION)
      askToRemove()

      act(() => { confirmButton()!.click() })

      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestDeleteConnection', connectionId: 'conn-1' }))
      expect(onTrackRequest).toHaveBeenCalledTimes(1)
    })

    it('closes the question without sending anything when it is canceled', () => {
      render(CONNECTION)
      askToRemove()

      act(() => { cancelButton()!.click() })

      expect(container.querySelector('.inline-delete-confirm')).toBeNull()
      expect(postMessage).not.toHaveBeenCalled()
      expect(onTrackRequest).not.toHaveBeenCalled()
    })

    it('shows Removing and disables the confirm button while a request is pending', () => {
      render(CONNECTION)
      askToRemove()

      render(CONNECTION, 'pending-1')

      expect(confirmButton()!.textContent).toBe('Removing...')
      expect(confirmButton()!.disabled).toBe(true)
    })

    it('closes the question once the removal request settles without removing the row', () => {
      // The settings page marks a tracked request as pending in the same event that sends it, so the stand-in does the same.
      onTrackRequest = vi.fn<(id: string) => void>((id) => {
        root.render(<ConnectionRow connection={CONNECTION} pendingId={id} onTrackRequest={onTrackRequest} />)
      })
      render(CONNECTION)
      askToRemove()
      act(() => { confirmButton()!.click() })
      expect(container.querySelector('.inline-delete-confirm')).not.toBeNull()

      render(CONNECTION, null)

      expect(container.querySelector('.inline-delete-confirm')).toBeNull()
    })
  })

  it('allows editing and saving the friendly name and description', () => {
    render(CONNECTION)
    act(() => { container.querySelector<HTMLButtonElement>('.connections-row-action-button')!.click() })
    const nameInput = container.querySelector<HTMLInputElement>('.connections-row-edit-name')!
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setter.call(nameInput, 'GitHub (work)')
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => { container.querySelector<HTMLButtonElement>('.connections-row-action-primary')!.click() })
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestUpdateConnectionMetadata', connectionId: 'conn-1', friendlyName: 'GitHub (work)' }))
  })

  function buttonLabeled(label: string): HTMLButtonElement | undefined {
    return Array.from(container.querySelectorAll<HTMLButtonElement>('.connections-row-action-button')).find((button) => button.textContent === label)
  }

  function setInputValue(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setter.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('shows Check Status and no Reconnect for a healthy connection', () => {
    render(CONNECTION)
    expect(buttonLabeled('Check Status')).toBeDefined()
    expect(buttonLabeled('Reconnect')).toBeUndefined()
  })

  it('keeps Check Status when the last check failed for a non-credential reason', () => {
    render({ ...CONNECTION, lastConnectionStatus: 'error' })
    expect(buttonLabeled('Check Status')).toBeDefined()
    expect(buttonLabeled('Reconnect')).toBeUndefined()
  })

  it('replaces Check Status with Reconnect when credentials need reconnecting', () => {
    render({ ...CONNECTION, lastConnectionStatus: 'needs_reconnect' })
    expect(buttonLabeled('Check Status')).toBeUndefined()
    act(() => { buttonLabeled('Reconnect')!.click() })
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestReconnectConnection', connectionId: 'conn-1' }))
    expect(onTrackRequest).toHaveBeenCalled()
  })

  it('offers Reconnect when the stored token is unavailable', () => {
    render({ ...CONNECTION, authKind: 'oauth', lastConnectionStatus: 'token_unavailable' })
    act(() => { buttonLabeled('Reconnect')!.click() })
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestReconnectConnection', connectionId: 'conn-1' }))
  })

  it('shows a local server as running on this Mac instead of its internal address', () => {
    render({ ...CONNECTION, authKind: 'local', serverUrl: 'basil-stdio://conn-1' })
    expect(container.querySelector('.connections-row-url')?.textContent).toBe('Runs on this Mac')
    expect(container.textContent).not.toContain('basil-stdio://')
  })

  it('reconnects a local server by starting it again rather than asking for a sign-in', () => {
    render({ ...CONNECTION, authKind: 'local', serverUrl: 'basil-stdio://conn-1', lastConnectionStatus: 'needs_reconnect' })
    act(() => { buttonLabeled('Reconnect')!.click() })
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestRefreshTools', connectionId: 'conn-1' }))
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'requestReconnectConnection' }))
  })

  it('disables Reconnect while another request is pending', () => {
    render({ ...CONNECTION, lastConnectionStatus: 'needs_reconnect' }, 'other-request')
    expect(buttonLabeled('Reconnect')!.disabled).toBe(true)
  })

  it('asks for a replacement token instead of starting a browser flow for pasted-token connections', () => {
    render({ ...CONNECTION, authKind: 'manual_token', lastConnectionStatus: 'needs_reconnect' })
    act(() => { buttonLabeled('Reconnect')!.click() })
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'requestReconnectConnection' }))
    const tokenInput = container.querySelector<HTMLInputElement>('.connections-row-edit-token')!
    expect(tokenInput.type).toBe('password')
    expect(buttonLabeled('Save Token')!.disabled).toBe(true)

    setInputValue(tokenInput, '   ')
    expect(buttonLabeled('Save Token')!.disabled).toBe(true)

    setInputValue(tokenInput, '  new-secret  ')
    act(() => { buttonLabeled('Save Token')!.click() })
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestReplaceConnectionToken', connectionId: 'conn-1', bearerToken: 'new-secret' }))
    expect(container.querySelector('.connections-row-edit-token')).toBeNull()
  })

  it('cancels token replacement without sending anything', () => {
    render({ ...CONNECTION, authKind: 'manual_token', lastConnectionStatus: 'token_unavailable' })
    act(() => { buttonLabeled('Reconnect')!.click() })
    setInputValue(container.querySelector<HTMLInputElement>('.connections-row-edit-token')!, 'typed-but-abandoned')
    act(() => { buttonLabeled('Cancel')!.click() })
    expect(container.querySelector('.connections-row-edit-token')).toBeNull()
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'requestReplaceConnectionToken' }))
    act(() => { buttonLabeled('Reconnect')!.click() })
    expect(container.querySelector<HTMLInputElement>('.connections-row-edit-token')!.value).toBe('')
  })

  describe('connection icon', () => {
    const CHOSEN_ICON = 'data:image/png;base64,AAAA'
    const OTHER_SERVER: MCPConnection = { ...CONNECTION, serverUrl: 'https://example.test/mcp', authKind: 'manual_token' }

    function beginEditing() {
      act(() => { buttonLabeled('Edit')!.click() })
    }

    function iconAddressInput(): HTMLInputElement {
      return container.querySelector<HTMLInputElement>('.connections-row-icon-edit-address')!
    }

    it('draws the plug glyph for a server with no known or chosen icon', () => {
      render(OTHER_SERVER)
      const tile = container.querySelector('[data-testid="connection-icon"]')!
      expect(tile.querySelector('img')).toBeNull()
      expect(tile.querySelector('svg')).not.toBeNull()
    })

    it('draws the bundled mark for a server Basil already recognizes', () => {
      render(CONNECTION)
      expect(container.querySelector('[data-testid="connection-icon"] img')).not.toBeNull()
    })

    it('draws the icon the backend sends, ahead of any bundled mark', () => {
      render({ ...CONNECTION, serverIconDataUrl: CHOSEN_ICON })
      expect(container.querySelector<HTMLImageElement>('[data-testid="connection-icon"] img')!.getAttribute('src')).toBe(CHOSEN_ICON)
    })

    it('falls back to the plug glyph when the only icon fails to load', () => {
      render({ ...OTHER_SERVER, serverIconDataUrl: CHOSEN_ICON })
      const image = container.querySelector<HTMLImageElement>('[data-testid="connection-icon"] img')!
      act(() => { image.dispatchEvent(new Event('error')) })
      expect(container.querySelector('[data-testid="connection-icon"] img')).toBeNull()
      expect(container.querySelector('[data-testid="connection-icon"] svg')).not.toBeNull()
    })

    it('does not show the icon controls until the row is being edited', () => {
      render(OTHER_SERVER)
      expect(iconAddressInput()).toBeNull()
      beginEditing()
      expect(iconAddressInput()).not.toBeNull()
    })

    it('sends the trimmed address and clears the field', () => {
      render(OTHER_SERVER)
      beginEditing()
      expect(buttonLabeled('Set Icon')!.disabled).toBe(true)
      setInputValue(iconAddressInput(), '   ')
      expect(buttonLabeled('Set Icon')!.disabled).toBe(true)
      setInputValue(iconAddressInput(), '  https://example.test/icon.png  ')
      act(() => { buttonLabeled('Set Icon')!.click() })
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestSetConnectionIcon', connectionId: 'conn-1', source: 'https://example.test/icon.png' }))
      expect(onTrackRequest).toHaveBeenCalledTimes(1)
      expect(iconAddressInput().value).toBe('')
    })

    it('asks the app to open its file chooser and tracks the request', () => {
      render(OTHER_SERVER)
      beginEditing()
      act(() => { buttonLabeled('Choose Image…')!.click() })
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestChooseConnectionIconFile', connectionId: 'conn-1' }))
      expect(onTrackRequest).toHaveBeenCalledTimes(1)
    })

    it('disables Choose Image while another request is pending', () => {
      render(OTHER_SERVER)
      beginEditing()
      act(() => { root.render(<ConnectionRow connection={OTHER_SERVER} pendingId="other-request" onTrackRequest={onTrackRequest} />) })
      expect(buttonLabeled('Choose Image…')!.disabled).toBe(true)
    })

    it('sends the address when Enter is pressed in the field', () => {
      render(OTHER_SERVER)
      beginEditing()
      setInputValue(iconAddressInput(), 'https://example.test/icon.png')
      act(() => { iconAddressInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestSetConnectionIcon', source: 'https://example.test/icon.png' }))
    })

    it('offers Remove Icon only when the person chose an icon, and sends the clear request', () => {
      render({ ...OTHER_SERVER, serverIconDataUrl: CHOSEN_ICON })
      beginEditing()
      expect(buttonLabeled('Remove Icon')).toBeUndefined()
      act(() => { root.render(<ConnectionRow connection={{ ...OTHER_SERVER, serverIconDataUrl: CHOSEN_ICON, customIconDataUrl: CHOSEN_ICON }} pendingId={null} onTrackRequest={onTrackRequest} />) })
      act(() => { buttonLabeled('Remove Icon')!.click() })
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestClearConnectionIcon', connectionId: 'conn-1' }))
    })

    it('disables the icon buttons while another request is pending', () => {
      render({ ...OTHER_SERVER, customIconDataUrl: CHOSEN_ICON })
      beginEditing()
      act(() => { root.render(<ConnectionRow connection={{ ...OTHER_SERVER, customIconDataUrl: CHOSEN_ICON }} pendingId="other-request" onTrackRequest={onTrackRequest} />) })
      expect(iconAddressInput().disabled).toBe(true)
      expect(buttonLabeled('Remove Icon')!.disabled).toBe(true)
    })

    it('does not send an icon request when the row is saved', () => {
      render(OTHER_SERVER)
      beginEditing()
      setInputValue(iconAddressInput(), 'https://example.test/icon.png')
      act(() => { container.querySelector<HTMLButtonElement>('.connections-row-action-primary')!.click() })
      expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'requestSetConnectionIcon' }))
    })
  })
})
