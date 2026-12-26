// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import IconButton, { iconButtonClassName } from './IconButton'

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

function button(): HTMLButtonElement {
  return container.querySelector('button')!
}

describe('IconButton', () => {
  it('is named by ariaLabel and shows its tooltip instantly', () => {
    act(() => root.render(<IconButton ariaLabel="Focus here" tooltip="Focus here: show only this item"><svg /></IconButton>))
    expect(button().getAttribute('aria-label')).toBe('Focus here')
    expect(button().getAttribute('title')).toBe('Focus here: show only this item')
    expect(button().hasAttribute('data-tooltip-instant')).toBe(true)
    expect(button().type).toBe('button')
  })

  it('omits the tooltip attributes when there is no tooltip', () => {
    act(() => root.render(<IconButton ariaLabel="Close"><svg /></IconButton>))
    expect(button().hasAttribute('title')).toBe(false)
    expect(button().hasAttribute('data-tooltip-instant')).toBe(false)
  })

  it('uses the md size by default and the sm size on request', () => {
    act(() => root.render(<IconButton ariaLabel="One"><svg /></IconButton>))
    expect(button().className).toContain('basil-icon-btn--md')
    act(() => root.render(<IconButton ariaLabel="One" size="sm"><svg /></IconButton>))
    expect(button().className).toContain('basil-icon-btn--sm')
    expect(button().className).not.toContain('basil-icon-btn--md')
  })

  it('reports an on state through the active class and aria-pressed, and stays unpressed-less when no state is given', () => {
    act(() => root.render(<IconButton ariaLabel="Links" active><svg /></IconButton>))
    expect(button().className).toContain('basil-icon-btn--active')
    expect(button().getAttribute('aria-pressed')).toBe('true')
    act(() => root.render(<IconButton ariaLabel="Links" active={false}><svg /></IconButton>))
    expect(button().getAttribute('aria-pressed')).toBe('false')
    act(() => root.render(<IconButton ariaLabel="Links"><svg /></IconButton>))
    expect(button().hasAttribute('aria-pressed')).toBe(false)
  })

  it('leaves aria-pressed off when the caller reports aria-expanded instead', () => {
    act(() => root.render(<IconButton ariaLabel="Reply" active aria-expanded><svg /></IconButton>))
    expect(button().getAttribute('aria-expanded')).toBe('true')
    expect(button().hasAttribute('aria-pressed')).toBe(false)
    expect(button().className).toContain('basil-icon-btn--active')
  })

  it('forwards clicks and honors disabled', () => {
    const onClick = vi.fn()
    act(() => root.render(<IconButton ariaLabel="Go" onClick={onClick}><svg /></IconButton>))
    act(() => { button().click() })
    expect(onClick).toHaveBeenCalledTimes(1)
    act(() => root.render(<IconButton ariaLabel="Go" disabled onClick={onClick}><svg /></IconButton>))
    act(() => { button().click() })
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('builds the same classes for call sites that render their own button', () => {
    expect(iconButtonClassName({ size: 'sm', danger: true, active: true, className: 'extra' })).toBe(
      'basil-icon-btn basil-icon-btn--sm basil-icon-btn--active basil-icon-btn--danger extra',
    )
  })
})
