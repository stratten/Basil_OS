// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { publishVoiceMeter, useVoiceMeter } from './voiceMeterStore'

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Reader({ onRender }: { onRender: (level: number) => void }) {
  const level = useVoiceMeter()
  onRender(level)
  return null
}

describe('voice meter store', () => {
  afterEach(() => publishVoiceMeter(0))

  it('gives readers the latest level, clamped to the range of the meter, and ignores a level that is not a number', async () => {
    const seen: number[] = []
    const host = document.createElement('div')
    const root = createRoot(host)
    await act(async () => { root.render(<Reader onRender={(level) => seen.push(level)} />) })

    await act(async () => { publishVoiceMeter(0.4) })
    await act(async () => { publishVoiceMeter(7) })
    await act(async () => { publishVoiceMeter(-3) })
    await act(async () => { publishVoiceMeter(Number.NaN) })

    expect(seen).toEqual([0, 0.4, 1, 0])
    act(() => root.unmount())
  })

  it('does not wake a reader when the level has not changed', async () => {
    let renders = 0
    const host = document.createElement('div')
    const root = createRoot(host)
    await act(async () => { root.render(<Reader onRender={() => { renders += 1 }} />) })
    await act(async () => { publishVoiceMeter(0.5) })
    const before = renders

    await act(async () => { publishVoiceMeter(0.5) })

    expect(renders).toBe(before)
    act(() => root.unmount())
  })
})
