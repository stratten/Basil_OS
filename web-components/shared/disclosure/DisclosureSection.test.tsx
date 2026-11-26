// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import DisclosureSection from './DisclosureSection'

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

const summary = () => container.querySelector('button') as HTMLButtonElement
const body = () => container.querySelector('.basil-collapsible-region') as HTMLElement

describe('DisclosureSection', () => {
  it('starts closed with the body mounted but inert, and links the button to the body', () => {
    act(() => {
      root.render(<DisclosureSection summary="Show details" className="frame" summaryClassName="look" bodyClassName="text"><p>Hidden text</p></DisclosureSection>)
    })
    expect(summary().getAttribute('aria-expanded')).toBe('false')
    expect(summary().className).toBe('basil-disclosure-section__summary look')
    expect(summary().getAttribute('aria-controls')).toBe(body().id)
    expect(body().hasAttribute('inert')).toBe(true)
    expect(container.querySelector('.text')?.textContent).toBe('Hidden text')
    expect(container.firstElementChild?.className).toBe('frame')
  })

  it('can leave the summary unwrapped so its parts are the button\'s own flex items, and gives the body its stable class', () => {
    act(() => {
      root.render(<DisclosureSection summary={<><span>Context</span><time>0:12</time></>} summaryWrapped={false} bodyClassName="text"><p>Body</p></DisclosureSection>)
    })
    expect(Array.from(summary().children).map(node => node.tagName)).toEqual(['svg', 'SPAN', 'TIME'])
    expect(container.querySelector('.text')?.classList.contains('basil-disclosure-section__body')).toBe(true)
  })

  it('keeps its own state when uncontrolled, and opens on press', () => {
    act(() => {
      root.render(<DisclosureSection summary="Show details"><p>Body</p></DisclosureSection>)
    })
    act(() => summary().click())
    expect(summary().getAttribute('aria-expanded')).toBe('true')
    expect(body().hasAttribute('inert')).toBe(false)
  })

  it('starts open when asked to', () => {
    act(() => {
      root.render(<DisclosureSection summary="Hide details" defaultOpen><p>Body</p></DisclosureSection>)
    })
    expect(summary().getAttribute('aria-expanded')).toBe('true')
  })

  it('reports the change and leaves the state to the parent when controlled', () => {
    const onOpenChange = vi.fn()
    act(() => {
      root.render(<DisclosureSection summary="Show" open={false} onOpenChange={onOpenChange}><p>Body</p></DisclosureSection>)
    })
    act(() => summary().click())
    expect(onOpenChange).toHaveBeenCalledWith(true)
    expect(summary().getAttribute('aria-expanded')).toBe('false')
  })
})
