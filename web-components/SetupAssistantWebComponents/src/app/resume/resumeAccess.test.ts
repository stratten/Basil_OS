import { describe, expect, it, vi } from 'vitest'

import type { SetupAgentModelAccess, SetupAgentModelAccessOption } from '@/types'

import { resolveResumeAccess } from './resumeAccess'

const LOCAL: SetupAgentModelAccess = { mode: 'local', local_model_id: 'Qwen-qwen35-9b-q4km', resolved: true }
const CLOUD: SetupAgentModelAccess = { mode: 'provider_key', provider: 'anthropic', model_id: 'claude', resolved: true }

function localOption(downloaded: boolean | null): SetupAgentModelAccessOption {
  return { mode: 'local', available: downloaded === true, downloaded, requires_provider_key_input: false }
}

function providerOption(overrides: Partial<SetupAgentModelAccessOption> = {}): SetupAgentModelAccessOption {
  return { mode: 'provider_key', available: true, provider: 'anthropic', model_id: 'claude', requires_provider_key_input: false, ...overrides }
}

describe('resolveResumeAccess', () => {
  it('leaves a cloud route alone without asking the backend anything', async () => {
    const fetchOptions = vi.fn()
    const selectAccess = vi.fn()

    expect(await resolveResumeAccess(CLOUD, { fetchOptions, selectAccess })).toBe(CLOUD)
    expect(fetchOptions).not.toHaveBeenCalled()
  })

  it('keeps a saved local route while its model is still on disk', async () => {
    const fetchOptions = vi.fn().mockResolvedValue({ options: [localOption(true), providerOption()] })
    const selectAccess = vi.fn()

    expect(await resolveResumeAccess(LOCAL, { fetchOptions, selectAccess })).toBe(LOCAL)
    expect(selectAccess).not.toHaveBeenCalled()
  })

  it('switches to a saved provider key when the local model was deleted since the session was saved', async () => {
    const fetchOptions = vi.fn().mockResolvedValue({ options: [localOption(false), providerOption()] })
    const selectAccess = vi.fn().mockResolvedValue({ access: CLOUD })

    expect(await resolveResumeAccess(LOCAL, { fetchOptions, selectAccess })).toEqual(CLOUD)
    expect(selectAccess).toHaveBeenCalledWith({ mode: 'provider_key', provider: 'anthropic', model_id: 'claude' })
  })

  it('returns the saved route when the model is gone and there is no saved provider key to use', async () => {
    const fetchOptions = vi.fn().mockResolvedValue({
      options: [localOption(false), providerOption({ provider: null, model_id: null, requires_provider_key_input: true })],
    })
    const selectAccess = vi.fn()

    expect(await resolveResumeAccess(LOCAL, { fetchOptions, selectAccess })).toBe(LOCAL)
    expect(selectAccess).not.toHaveBeenCalled()
  })

  it('returns the saved route when the backend cannot be asked or refuses the switch', async () => {
    expect(await resolveResumeAccess(LOCAL, { fetchOptions: vi.fn().mockRejectedValue(new Error('offline')), selectAccess: vi.fn() })).toBe(LOCAL)

    const fetchOptions = vi.fn().mockResolvedValue({ options: [localOption(false), providerOption()] })
    expect(await resolveResumeAccess(LOCAL, { fetchOptions, selectAccess: vi.fn().mockRejectedValue(new Error('no')) })).toBe(LOCAL)
  })
})
