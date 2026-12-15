// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import AnimatedContentHeight from './AnimatedContentHeight'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: Root
let contentHeight = 0

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  // jsdom has no layout, so the content reports whatever height the test says the current layout has.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('basil-collapsible-region__content')) return contentHeight
    return Number.parseFloat(this.style.height) || contentHeight
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

function renderSwap(opened: boolean, height: number) {
  contentHeight = height
  act(() => {
    root.render(
      <AnimatedContentHeight changeKey={opened}>
        {opened ? <p data-testid="opened">opened</p> : <p data-testid="folded">folded</p>}
      </AnimatedContentHeight>,
    )
  })
  return container.firstElementChild as HTMLElement
}

describe('AnimatedContentHeight', () => {
  it('mounts the new content in the same commit and starts the frame at the old height', () => {
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ transitionDuration: '0.4s', transitionDelay: '0s' } as CSSStyleDeclaration)
    const frame = renderSwap(false, 60)
    expect(frame.style.height).toBe('')

    renderSwap(true, 300)
    expect(container.querySelector('[data-testid="opened"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="folded"]')).toBeNull()
    expect(frame.style.height).toBe('300px')
  })

  it('animates a collapse from the opened height down to the folded height', () => {
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ transitionDuration: '0.4s', transitionDelay: '0s' } as CSSStyleDeclaration)
    const frame = renderSwap(true, 300)
    renderSwap(false, 60)
    expect(frame.style.height).toBe('60px')
  })

  it('releases the explicit height when the height transition ends', () => {
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ transitionDuration: '0.4s', transitionDelay: '0s' } as CSSStyleDeclaration)
    const frame = renderSwap(false, 60)
    renderSwap(true, 300)
    expect(frame.style.height).toBe('300px')

    const other = new Event('transitionend', { bubbles: true })
    Object.assign(other, { propertyName: 'opacity' })
    act(() => { frame.dispatchEvent(other) })
    expect(frame.style.height).toBe('300px')

    const done = new Event('transitionend', { bubbles: true })
    Object.assign(done, { propertyName: 'height' })
    act(() => { frame.dispatchEvent(done) })
    expect(frame.style.height).toBe('')
  })

  it('leaves no explicit height when there is no transition to wait for', () => {
    const frame = renderSwap(false, 60)
    renderSwap(true, 300)
    expect(container.querySelector('[data-testid="opened"]')).not.toBeNull()
    expect(frame.style.height).toBe('')
  })

  it('does nothing when the swap does not change the height', () => {
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ transitionDuration: '0.4s', transitionDelay: '0s' } as CSSStyleDeclaration)
    const frame = renderSwap(false, 100)
    renderSwap(true, 100)
    expect(frame.style.height).toBe('')
  })
})
