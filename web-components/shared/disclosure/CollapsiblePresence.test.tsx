// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import CollapsiblePresence from './CollapsiblePresence'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: Root
let transitioning: boolean

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  transitioning = false
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

/** jsdom has no stylesheet, so a region reports no transition and closes at once. A test that needs to see the region while it is closing makes the frame report a transition that never ends until the test ends it. */
function pretendRegionsTransition() {
  transitioning = true
  const original = window.getComputedStyle
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element, pseudo?: string | null) => {
    const style = original(element, pseudo)
    if (!transitioning || !(element instanceof HTMLElement) || !element.classList.contains('basil-collapsible-region')) return style
    return new Proxy(style, {
      get: (target, property) => (property === 'transitionDuration' ? '0.4s' : property === 'transitionDelay' ? '0s' : Reflect.get(target, property)),
    })
  })
}

function renderPresence(visible: boolean, label = 'content') {
  act(() => {
    root.render(
      <CollapsiblePresence visible={visible} className="staged">
        <span data-testid="content">{label}</span>
      </CollapsiblePresence>,
    )
  })
}

const region = () => container.querySelector('.basil-collapsible-region') as HTMLElement | null

describe('CollapsiblePresence', () => {
  it('renders nothing while it has never been visible', () => {
    renderPresence(false)
    expect(region()).toBeNull()
  })

  it('shows what it is given, open and not inert, when it is visible on the first render', () => {
    renderPresence(true)
    expect(region()?.hasAttribute('inert')).toBe(false)
    expect(region()?.classList.contains('is-collapsed')).toBe(false)
    expect(container.textContent).toBe('content')
  })

  it('mounts the content and opens it when it becomes visible', () => {
    renderPresence(false)
    renderPresence(true)
    expect(region()).not.toBeNull()
    expect(region()?.hasAttribute('inert')).toBe(false)
    expect(region()?.classList.contains('basil-collapsible-region--fade')).toBe(true)
    expect(region()?.classList.contains('staged')).toBe(true)
  })

  it('unmounts the content once it has closed', () => {
    renderPresence(true)
    renderPresence(false)
    expect(region()).toBeNull()
  })

  it('keeps showing what was last visible, inert, while it closes, and does not show newer children', () => {
    renderPresence(true, 'two staged')
    pretendRegionsTransition()
    renderPresence(false, 'nothing staged')
    expect(region()).not.toBeNull()
    expect(region()?.hasAttribute('inert')).toBe(true)
    expect(region()?.getAttribute('aria-hidden')).toBe('true')
    expect(container.textContent).toBe('two staged')
  })

  it('opens again if it becomes visible again before it has finished closing', () => {
    renderPresence(true, 'first')
    pretendRegionsTransition()
    renderPresence(false, 'ignored')
    renderPresence(true, 'second')
    expect(region()?.hasAttribute('inert')).toBe(false)
    expect(container.textContent).toBe('second')
  })
})
