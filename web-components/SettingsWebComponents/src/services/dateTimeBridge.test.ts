// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { notifyDateTimeSettingsReady, onDateTimeEvent, updateDateDisplaySettings } from './dateTimeBridge'

let postMessage: ReturnType<typeof vi.fn>

beforeEach(() => {
  postMessage = vi.fn()
  window.webkit = { messageHandlers: { basilDateTimeSettingsBridge: { postMessage } } }
})

describe('dateTimeBridge', () => {
  it('posts reactReady with protocolVersion 1', () => {
    notifyDateTimeSettingsReady()
    expect(postMessage).toHaveBeenCalledWith({ type: 'reactReady', protocolVersion: 1 })
  })

  it('posts only the fields it is asked to change, with a unique requestId', () => {
    const first = updateDateDisplaySettings({ dateFormat: 'dmy_numeric' })
    const second = updateDateDisplaySettings({ dateDisplayStyle: 'absolute', timeFormat: '24h' })
    expect(first).not.toBe(second)
    expect(postMessage).toHaveBeenNthCalledWith(1, { type: 'updateDateDisplaySettings', requestId: first, dateFormat: 'dmy_numeric' })
    expect(postMessage).toHaveBeenNthCalledWith(2, { type: 'updateDateDisplaySettings', requestId: second, dateDisplayStyle: 'absolute', timeFormat: '24h' })
  })

  it('dispatches queued events after subscribing and stops after unsubscribing', () => {
    const initial = { type: 'init', protocolVersion: 1, dateDisplayStyle: 'relative', dateFormat: 'system', timeFormat: 'system' } as const
    window.basilDateTimeSettings!.onEvent(initial)
    const handler = vi.fn()
    const unsubscribe = onDateTimeEvent(handler)
    expect(handler).toHaveBeenCalledWith(initial)

    const snapshot = { type: 'snapshot', dateDisplayStyle: 'absolute', dateFormat: 'ymd_numeric', timeFormat: '12h' } as const
    window.basilDateTimeSettings!.onEvent(snapshot)
    expect(handler).toHaveBeenCalledWith(snapshot)

    unsubscribe()
    window.basilDateTimeSettings!.onEvent({ ...snapshot, dateDisplayStyle: 'relative' })
    expect(handler).toHaveBeenCalledTimes(2)
  })
})
