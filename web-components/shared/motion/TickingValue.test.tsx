// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import TickingValue from './TickingValue'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const shown = () => container.firstElementChild as HTMLElement

describe('TickingValue', () => {
  it('shows its first value without animating it', () => {
    act(() => root.render(<TickingValue value={3} className="count" />))
    expect(shown().textContent).toBe('3')
    expect(shown().className).toBe('count')
  })

  it('replaces the element and marks it to animate when the value changes', () => {
    act(() => root.render(<TickingValue value={3} className="count" />))
    const first = shown()
    act(() => root.render(<TickingValue value={2} className="count" />))
    expect(shown()).not.toBe(first)
    expect(shown().textContent).toBe('2')
    expect(shown().className).toBe('count basil-ticked')
  })

  it('keeps the same element when the value has not changed', () => {
    act(() => root.render(<TickingValue value={3} className="count" />))
    const first = shown()
    act(() => root.render(<TickingValue value={3} className="count" />))
    expect(shown()).toBe(first)
  })

  it('shows its children in place of the value when given', () => {
    act(() => root.render(<TickingValue value={4}>/4</TickingValue>))
    expect(shown().textContent).toBe('/4')
  })
})
