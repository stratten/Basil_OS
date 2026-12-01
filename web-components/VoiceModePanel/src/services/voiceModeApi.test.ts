import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVoiceModeApi, describeFailure } from './voiceModeApi'

function respond(status: number, body: unknown): Response {
  return new Response(body === null ? '' : JSON.stringify(body), { status })
}

describe('describeFailure', () => {
  it('prefers the backend message, whether it is a string or an object', () => {
    expect(describeFailure(422, { detail: 'Unknown voice.' })).toBe('Unknown voice.')
    expect(describeFailure(409, { detail: { code: 'session_active', message: 'Stop Voice Mode before removing its download.' } })).toBe(
      'Stop Voice Mode before removing its download.',
    )
  })

  it('describes a conflict and any other failure in plain language', () => {
    expect(describeFailure(409, null)).toContain('conflicts with its current state')
    expect(describeFailure(500, null)).toBe("Basil's background service returned an error (500) for Voice Mode.")
  })
})

describe('createVoiceModeApi', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('calls the voice-mode routes with the right methods and bodies', async () => {
    const fetchMock = vi.fn(async () => respond(200, { records: [{ ts: '2026-01-01T00:00:00Z' }] }))
    vi.stubGlobal('fetch', fetchMock)
    const api = createVoiceModeApi('http://127.0.0.1:9000/')

    await api.updateSettings({ entry_mode: 'ambient' })
    await api.installPack()
    await api.removePack()
    await api.deleteVoiceprint().catch(() => undefined)
    const records = await api.readShadowLog(50)

    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit | undefined]>
    expect(calls[0][0]).toBe('http://127.0.0.1:9000/voice-mode/settings')
    expect(calls[0][1]).toMatchObject({ method: 'PUT', body: JSON.stringify({ entry_mode: 'ambient' }) })
    expect(calls[1]).toEqual(['http://127.0.0.1:9000/voice-mode/pack/install', { method: 'POST' }])
    expect(calls[2]).toEqual(['http://127.0.0.1:9000/voice-mode/pack', { method: 'DELETE' }])
    expect(calls[3]).toEqual(['http://127.0.0.1:9000/voice-mode/enrollment', { method: 'DELETE' }])
    expect(calls[4][0]).toBe('http://127.0.0.1:9000/voice-mode/shadow-log?limit=50')
    expect(records).toHaveLength(1)
  })

  it('reads the live state and asks for a task to be opened', async () => {
    const fetchMock = vi.fn(async (url: string) => (url.endsWith('/live') ? respond(200, { active: false, revision: 3, phase: 'idle' }) : respond(200, { opened: true })))
    vi.stubGlobal('fetch', fetchMock)
    const api = createVoiceModeApi('http://127.0.0.1:9000')

    expect(await api.getLive()).toMatchObject({ revision: 3, phase: 'idle' })
    await api.openTask('task-7')

    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit | undefined]>
    expect(calls[0][0]).toBe('http://127.0.0.1:9000/voice-mode/live')
    expect(calls[1][0]).toBe('http://127.0.0.1:9000/voice-mode/open-task')
    expect(calls[1][1]).toMatchObject({ method: 'POST', body: JSON.stringify({ task_id: 'task-7' }) })
  })

  it('reports why a task could not be opened', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond(502, { detail: 'The Basil app is not connected, so it could not be asked to do that.' })))
    await expect(createVoiceModeApi('http://127.0.0.1:9000').openTask('task-7')).rejects.toThrow('The Basil app is not connected')
  })

  it('turns a backend error into the backend message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond(409, { detail: { code: 'session_active', message: 'Stop Voice Mode first.' } })))
    await expect(createVoiceModeApi('http://127.0.0.1:9000').removePack()).rejects.toThrow('Stop Voice Mode first.')
  })

  it('reports an unreachable backend without leaking the network error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Load failed') }))
    await expect(createVoiceModeApi('http://127.0.0.1:9000').getStatus()).rejects.toThrow('not available yet')
  })

  it('rejects an unreadable status body', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 200 })))
    await expect(createVoiceModeApi('http://127.0.0.1:9000').getStatus()).rejects.toThrow('could not read')
  })

  it('lists the reasoning models from the same endpoint every other model picker reads, and unwraps the list', async () => {
    const models = [{ id: 'qwen3-8b', name: 'qwen3-8b', display_name: 'Qwen3 8B', category: 'local' }]
    const fetchMock = vi.fn(async () => respond(200, { models }))
    vi.stubGlobal('fetch', fetchMock)

    expect(await createVoiceModeApi('http://127.0.0.1:9000').getReasoningModels()).toEqual(models)
    expect((fetchMock.mock.calls as unknown as Array<[string]>)[0][0]).toBe('http://127.0.0.1:9000/settings/api_models/reasoning')
  })

  it('reports a model list the backend could not produce with its own message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond(503, { detail: 'Basil could not list the reasoning models yet. Try again in a moment.' })))
    await expect(createVoiceModeApi('http://127.0.0.1:9000').getReasoningModels()).rejects.toThrow('could not list the reasoning models')
  })

  it('reads the live session from the live route', async () => {
    const live = { active: true, thinking: false, watching: [], transcript: [], actions: [], question: 'Stop it?', approvals: [] }
    const fetchMock = vi.fn(async () => respond(200, live))
    vi.stubGlobal('fetch', fetchMock)

    expect(await createVoiceModeApi('http://127.0.0.1:9000').getLive()).toEqual(live)
    expect((fetchMock.mock.calls as unknown as Array<[string]>)[0][0]).toBe('http://127.0.0.1:9000/voice-mode/live')
  })
})
