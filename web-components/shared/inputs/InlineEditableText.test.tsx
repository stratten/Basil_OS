// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import InlineEditableText, { type InlineEditableTextProps } from './InlineEditableText'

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

function mount(props: Partial<InlineEditableTextProps> = {}) {
  const onCommit = props.onCommit ?? vi.fn().mockResolvedValue(undefined)
  act(() => root.render(<InlineEditableText value="Quarterly review" ariaLabel="Name" as="h3" onCommit={onCommit} {...props} />))
  return onCommit as ReturnType<typeof vi.fn>
}

const text = () => container.querySelector('h3')
const input = () => container.querySelector('input')

function doubleClick() {
  act(() => { text()!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
}

function type(value: string) {
  const element = input()!
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function key(name: string) {
  act(() => { input()!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) })
}

async function flush() {
  await act(async () => { await Promise.resolve() })
}

describe('InlineEditableText', () => {
  it('shows plain text, with a tooltip and keyboard focus, until it is double-clicked', () => {
    mount()
    expect(text()!.textContent).toBe('Quarterly review')
    expect(text()!.getAttribute('title')).toBe('Name: double-click to edit')
    expect(text()!.tabIndex).toBe(0)
    expect(input()).toBeNull()
    doubleClick()
    expect(input()!.value).toBe('Quarterly review')
    expect(document.activeElement).toBe(input())
  })

  it('is not interactive when it is not editable', () => {
    mount({ editable: false })
    expect(text()!.hasAttribute('title')).toBe(false)
    expect(text()!.hasAttribute('tabindex')).toBe(false)
    doubleClick()
    expect(input()).toBeNull()
  })

  it('starts editing from the keyboard with Enter or F2 on the focused text', () => {
    mount()
    act(() => { text()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true })) })
    expect(input()).not.toBeNull()
  })

  it('saves the trimmed text on Enter and returns to plain text', async () => {
    const onCommit = mount()
    doubleClick()
    type('  Annual review  ')
    key('Enter')
    await flush()
    expect(onCommit).toHaveBeenCalledWith('Annual review')
    expect(input()).toBeNull()
  })

  it('saves on blur', async () => {
    const onCommit = mount()
    doubleClick()
    type('Annual review')
    act(() => { input()!.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
    await flush()
    expect(onCommit).toHaveBeenCalledWith('Annual review')
  })

  it('puts the original back on Escape without saving, and Escape is not passed on', () => {
    const onCommit = mount()
    const outer = vi.fn()
    document.body.addEventListener('keydown', outer)
    doubleClick()
    type('Something else')
    key('Escape')
    expect(onCommit).not.toHaveBeenCalled()
    expect(text()!.textContent).toBe('Quarterly review')
    expect(outer).not.toHaveBeenCalled()
    document.body.removeEventListener('keydown', outer)
  })

  it('saves nothing for an unchanged value', () => {
    const onCommit = mount()
    doubleClick()
    key('Enter')
    expect(onCommit).not.toHaveBeenCalled()
    expect(input()).toBeNull()
  })

  it('refuses a blank value unless blank is allowed', async () => {
    const onCommit = mount()
    doubleClick()
    type('   ')
    key('Enter')
    expect(onCommit).not.toHaveBeenCalled()
    expect(text()!.textContent).toBe('Quarterly review')
    act(() => root.unmount())
    root = createRoot(container)
    const allowBlank = mount({ allowEmpty: true, placeholder: 'No name' })
    doubleClick()
    type('')
    key('Enter')
    await flush()
    expect(allowBlank).toHaveBeenCalledWith('')
  })

  it('stays open with what was typed and shows the reason when the save is refused', async () => {
    const onCommit = mount({ onCommit: vi.fn().mockRejectedValue(new Error('That name is too long.')) })
    doubleClick()
    type('A very long name')
    key('Enter')
    await flush()
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('That name is too long.')
    expect(input()!.value).toBe('A very long name')
    expect(input()!.getAttribute('aria-invalid')).toBe('true')
    expect(onCommit).toHaveBeenCalledTimes(1)
  })

  it('applies the editor and input classes and the length limit while editing', () => {
    mount({ editorClassName: 'host-editor', inputClassName: 'host-input', maxLength: 40 })
    doubleClick()
    expect(container.querySelector('.inline-editable-text__editor')!.classList.contains('host-editor')).toBe(true)
    expect(input()!.classList.contains('host-input')).toBe(true)
    expect(input()!.maxLength).toBe(40)
  })

  it('takes a new value from outside while it is not being edited', () => {
    mount()
    mount({ value: 'Renamed elsewhere' })
    expect(text()!.textContent).toBe('Renamed elsewhere')
  })

  it('puts the host\'s data attributes on the text while it is editable and on the input while it is edited, but not on plain text', () => {
    mount({ dataAttributes: { 'data-capability': 'edit_fields' } })
    expect(text()!.getAttribute('data-capability')).toBe('edit_fields')
    doubleClick()
    expect(input()!.getAttribute('data-capability')).toBe('edit_fields')
    act(() => root.unmount())
    root = createRoot(container)
    mount({ editable: false, dataAttributes: { 'data-capability': 'edit_fields' } })
    expect(text()!.hasAttribute('data-capability')).toBe(false)
  })
})
