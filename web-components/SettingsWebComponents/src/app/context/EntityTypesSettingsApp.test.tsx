// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EntityTypesSettingsApp } from './EntityTypesSettingsApp'

let container: HTMLElement
let root: Root
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.basilSettingsConfig = { apiBaseUrl: 'http://127.0.0.1:8765' }
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/v1/graph/entity-types')) {
      return new Response(
        JSON.stringify({
          entity_types: [
            {
              type_key: 'client',
              label: 'Client',
              plural_label: 'Clients',
              description: 'Customer organization',
              icon_hint: 'tag',
              is_hub: true,
              default_layout: 'constellation_3d',
              is_builtin: false,
              status: 'active',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/api/v1/graph/attribute-definitions')) {
      return new Response(
        JSON.stringify({
          definitions: [
            {
              id: 'attr-1',
              entity_type: 'client',
              key: 'account_tier',
              label: 'Account Tier',
              value_type: 'enum',
              enum_values: ['strategic', 'growth'],
              description: 'Tier classification',
              is_builtin: false,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)

  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  delete window.basilSettingsConfig
  vi.unstubAllGlobals()
})

describe('EntityTypesSettingsApp', () => {
  it('configures the shared graph API base URL and loads types and fields', async () => {
    await act(async () => {
      root.render(<EntityTypesSettingsApp />)
    })

    expect(container.querySelector('.entity-types-settings-shell')).not.toBeNull()
    expect(container.querySelector('[data-testid="entity-schema-manager"]')).not.toBeNull()
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8765/api/v1/graph/entity-types',
      expect.objectContaining({ method: 'GET' }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8765/api/v1/graph/attribute-definitions',
      expect.objectContaining({ method: 'GET' }),
    )
    expect(container.textContent).toContain('Client')
    expect(container.textContent).toContain('Account Tier')
  })
})
