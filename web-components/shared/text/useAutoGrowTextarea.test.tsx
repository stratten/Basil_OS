// @vitest-environment jsdom

import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { measurePlaceholderHeight, useAutoGrowTextarea } from './useAutoGrowTextarea'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: Root
const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
const originalScrollHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight)
  if (originalScrollHeight) Object.defineProperty(Element.prototype, 'scrollHeight', originalScrollHeight)
})

/** jsdom does no layout, so heights come from these stand-ins: the mirror div (the only aria-hidden div) reports the placeholder height, and the textarea reports one line of text. */
function stubLayout(placeholderHeight: number, textHeight: number) {
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute('aria-hidden') === 'true' ? placeholderHeight : 0
    },
  })
  Object.defineProperty(Element.prototype, 'scrollHeight', {
    configurable: true,
    get() {
      return textHeight
    },
  })
}

function Harness({ value, placeholder = 'Ask about this view or describe what to show...' }: { value: string; placeholder?: string }) {
  const ref = useRef<HTMLTextAreaElement | null>(null)
  useAutoGrowTextarea(ref, value, { minHeight: 38, maxHeight: 160 })
  return <textarea ref={ref} placeholder={placeholder} value={value} onChange={() => undefined} />
}

function textarea(): HTMLTextAreaElement {
  return container.querySelector('textarea')!
}

describe('measurePlaceholderHeight', () => {
  it('returns the wrapped height of the placeholder and cleans up its measuring element', () => {
    stubLayout(56, 18)
    act(() => root.render(<Harness value="" />))
    expect(measurePlaceholderHeight(textarea())).toBe(56)
    expect(document.body.querySelectorAll('div[aria-hidden="true"]').length).toBe(0)
  })

  it('returns 0 when there is no placeholder', () => {
    stubLayout(56, 18)
    act(() => root.render(<Harness value="" placeholder="" />))
    expect(measurePlaceholderHeight(textarea())).toBe(0)
  })
})

describe('useAutoGrowTextarea', () => {
  it('sizes an empty box to its wrapped placeholder instead of clipping it', () => {
    stubLayout(56, 18)
    act(() => root.render(<Harness value="" />))
    expect(textarea().style.height).toBe('56px')
  })

  it('keeps the minimum height when the placeholder fits on one line', () => {
    stubLayout(18, 18)
    act(() => root.render(<Harness value="" />))
    expect(textarea().style.height).toBe('38px')
  })

  it('sizes a box with text to the text, ignoring the placeholder height, and stops at the maximum', () => {
    stubLayout(56, 90)
    act(() => root.render(<Harness value="some typed text" />))
    expect(textarea().style.height).toBe('90px')
    stubLayout(56, 400)
    act(() => root.render(<Harness value="some typed text that is much longer" />))
    expect(textarea().style.height).toBe('160px')
  })
})
