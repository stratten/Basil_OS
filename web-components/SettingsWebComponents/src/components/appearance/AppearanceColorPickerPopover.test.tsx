// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppearanceColorPickerPopover } from './AppearanceColorPickerPopover'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe('AppearanceColorPickerPopover', () => {
  let container: HTMLDivElement
  let anchor: HTMLButtonElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    anchor = document.createElement('button')
    document.body.appendChild(anchor)
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    anchor.remove()
  })

  it('commits valid hex, restores last valid hex on invalid input without NaN, and closes on Escape', () => {
    const onChange = vi.fn()
    const onClose = vi.fn()
    act(() => {
      root.render(
        <AppearanceColorPickerPopover
          isOpen
          anchorRef={{ current: anchor }}
          title="Primary Color"
          red={0}
          green={0x30 / 255}
          blue={0x87 / 255}
          onChange={onChange}
          onClose={onClose}
        />,
      )
    })

    const hexInput = document.querySelector<HTMLInputElement>('input[aria-label="Hex color"]')!
    expect(hexInput.value).toBe('#003087')

    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(hexInput), 'value')!.set!
    act(() => {
      setter.call(hexInput, '#ZZZ')
      hexInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(onChange).not.toHaveBeenCalled()
    act(() => {
      hexInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    expect(hexInput.value).toBe('#003087')

    act(() => {
      setter.call(hexInput, '#00FF88')
      hexInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(onChange).toHaveBeenCalledWith({ red: 0, green: 1, blue: 0x88 / 255 })

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
