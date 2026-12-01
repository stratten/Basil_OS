// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { SetupFlavorChooser } from './SetupFlavorChooser'

let container: HTMLElement
let root: Root
const onChoose = vi.fn()

const options = () => [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
const continueButton = () => container.querySelector<HTMLButtonElement>('.welcome-intro-primary')!

beforeEach(() => {
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  onChoose.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => { root.render(<SetupFlavorChooser onChoose={onChoose} />) })
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

describe('SetupFlavorChooser', () => {
  it('offers the two styles with neither chosen, and Continue waits for a choice', () => {
    expect(options().map(option => option.querySelector('strong')!.textContent)).toEqual(['Talk it through', 'Answer a few questions'])
    expect(options().every(option => option.getAttribute('aria-checked') === 'false')).toBe(true)
    expect(continueButton().disabled).toBe(true)

    act(() => { continueButton().click() })

    expect(onChoose).not.toHaveBeenCalled()
  })

  it('reports the conversation-first style once it is picked and Continue is pressed', () => {
    act(() => { options()[0].click() })
    expect(options()[0].getAttribute('aria-checked')).toBe('true')
    expect(continueButton().disabled).toBe(false)

    act(() => { continueButton().click() })

    expect(onChoose).toHaveBeenCalledTimes(1)
    expect(onChoose).toHaveBeenCalledWith('conversation_first')
  })

  it('reports the guided-questions style, and changing the pick moves the selection', () => {
    act(() => { options()[0].click() })
    act(() => { options()[1].click() })
    expect(options().map(option => option.getAttribute('aria-checked'))).toEqual(['false', 'true'])

    act(() => { continueButton().click() })

    expect(onChoose).toHaveBeenCalledTimes(1)
    expect(onChoose).toHaveBeenCalledWith('guided_questions')
  })

  it('puts the bottom line of each style first, so the person does not have to read to the end to understand it', () => {
    const details = options().map(option => option.querySelector('span')!.textContent ?? '')

    expect(details[0].startsWith('We set up Basil by chatting')).toBe(true)
    expect(details[1].startsWith('I use your answers to start in the right place.')).toBe(true)
  })

  it('tells the person they can switch, so the choice does not feel final', () => {
    expect(container.textContent).toContain('You can switch to the other style from the next screen.')
  })
})
