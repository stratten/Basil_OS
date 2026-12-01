// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { GuidedSetup } from './GuidedSetup'
import { emptyGuidedAnswers, type GuidedProfileAnswers } from './guidedAnswers'

let container: HTMLElement
let root: Root
const onFinished = vi.fn()
const onSwitchStyle = vi.fn()

function Harness({ startAtLastQuestion = false, initial = emptyGuidedAnswers }: { startAtLastQuestion?: boolean; initial?: GuidedProfileAnswers }) {
  const [answers, setAnswers] = useState(initial)
  return (
    <GuidedSetup
      answers={answers}
      onAnswersChange={setAnswers}
      startAtLastQuestion={startAtLastQuestion}
      onFinished={onFinished}
      onSwitchStyle={onSwitchStyle}
    />
  )
}

function render(props: Parameters<typeof Harness>[0] = {}) {
  act(() => { root.render(<Harness {...props} />) })
}

const heading = () => container.querySelector('h2')!.textContent
const count = () => container.querySelector('.intro-step-count')!.textContent
const primary = () => container.querySelector<HTMLButtonElement>('.intro-step-primary')!
const back = () => container.querySelector<HTMLButtonElement>('.intro-step-back')!
const option = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('[role="radio"], [role="checkbox"]')].find(candidate => candidate.textContent!.includes(label))!
const click = (element: HTMLElement) => act(() => { element.click() })

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  onFinished.mockReset()
  onSwitchStyle.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

describe('GuidedSetup', () => {
  it('opens on the name question as step 1 of 7, and the button says Skip until a name is typed', () => {
    render()

    expect(heading()).toBe('What should I call you?')
    expect(count()).toBe('Setup Preferences: step 1 of 7')
    expect(primary().textContent).toBe('Skip for now')

    type(container.querySelector<HTMLInputElement>('input')!, 'Ada')

    expect(primary().textContent).toBe('Continue')
  })

  it('walks through all five questions and hands every answer to onFinished', () => {
    render()

    type(container.querySelector<HTMLInputElement>('input')!, 'Ada')
    click(primary())
    expect(heading()).toBe('What do you do?')
    expect(count()).toBe('Setup Preferences: step 2 of 7')
    click(option('Engineer or developer'))
    click(primary())
    expect(heading()).toBe('What would you like help with first?')
    click(option('Write and answer email faster'))
    click(option('Research and summarize things'))
    click(primary())
    expect(heading()).toBe('Where does your work happen?')
    click(option('Email'))
    click(option('Calendar'))
    click(primary())
    expect(heading()).toBe('Want help connecting them?')
    expect(count()).toBe('Setup Preferences: step 5 of 7')
    click(option('Walk me through connecting them'))
    expect(primary().textContent).toBe('Continue')
    click(primary())

    expect(onFinished).toHaveBeenCalledTimes(1)
    expect(onFinished).toHaveBeenCalledWith({
      preferredName: 'Ada',
      roleId: 'engineer',
      otherRole: '',
      goalIds: ['email', 'research'],
      otherGoal: '',
      toolIds: ['email', 'calendar'],
      otherTool: '',
      connectChoice: 'now',
    })
  })

  it('lets every question be skipped, finishing with the empty answers', () => {
    render()

    for (let question = 0; question < 5; question += 1) {
      expect(primary().textContent === 'Skip for now' || primary().textContent === 'Continue').toBe(true)
      click(primary())
    }

    expect(onFinished).toHaveBeenCalledWith(emptyGuidedAnswers)
  })

  it('stops at three goals, blocks a fourth, and frees a slot when one is removed', () => {
    render({ initial: { ...emptyGuidedAnswers, goalIds: ['email', 'meetings', 'research'] }, startAtLastQuestion: false })
    click(primary())
    click(primary())
    expect(heading()).toBe('What would you like help with first?')
    expect(container.textContent).toContain('3 of 3 chosen')

    const fourth = option('Plan my day and keep track of to-dos')
    expect(fourth.getAttribute('aria-disabled')).toBe('true')
    click(fourth)
    expect(fourth.getAttribute('aria-checked')).toBe('false')

    click(option('Research and summarize things'))
    expect(container.textContent).toContain('2 of 3 chosen')
    expect(option('Plan my day and keep track of to-dos').getAttribute('aria-disabled')).toBeNull()
    click(option('Plan my day and keep track of to-dos'))
    expect(option('Plan my day and keep track of to-dos').getAttribute('aria-checked')).toBe('true')
  })

  it('asks what the person does when they pick something else, and saves the typed role', () => {
    render()
    click(primary())
    click(option('Something else'))

    const input = container.querySelector<HTMLInputElement>('input[aria-label="Describe what you do"]')!
    type(input, 'nurse practitioner')
    click(primary())
    click(primary())
    click(primary())
    click(primary())

    expect(onFinished).toHaveBeenCalledWith(expect.objectContaining({ roleId: 'other', otherRole: 'nurse practitioner' }))
  })

  it('puts a product level between everyday admin and coding in the help-first list, and says how they differ', () => {
    render({ startAtLastQuestion: false })
    click(primary())
    click(primary())

    const labels = [...container.querySelectorAll('[role="checkbox"] strong')].map(node => node.textContent)
    expect(labels.indexOf('Organize my files and notes')).toBeLessThan(labels.indexOf('Product and project work'))
    expect(labels.indexOf('Product and project work')).toBeLessThan(labels.indexOf('Code and other technical work'))
    expect(option('Product and project work').textContent).toContain('without writing code')
    expect(option('Organize my files and notes').textContent).toContain('Everyday admin')
  })

  it('offers a free-text row for goals, keeps Skip until it is described, and saves what was typed', () => {
    render({ initial: { ...emptyGuidedAnswers } })
    click(primary())
    click(primary())
    click(option('Something else'))

    expect(primary().textContent).toBe('Skip for now')
    type(container.querySelector<HTMLInputElement>('input[aria-label="Describe what you would like help with"]')!, '  plan   a launch ')
    expect(primary().textContent).toBe('Continue')
    click(primary())
    click(primary())
    click(primary())

    expect(onFinished).toHaveBeenCalledWith(expect.objectContaining({ goalIds: ['other'], otherGoal: '  plan   a launch ' }))
  })

  it('offers a free-text row for tools and shows the typed tool on the connect question', () => {
    render({ initial: { ...emptyGuidedAnswers } })
    click(primary())
    click(primary())
    click(primary())
    click(option('Something else'))
    type(container.querySelector<HTMLInputElement>('input[aria-label="Describe where your work happens"]')!, 'Linear')
    click(primary())

    expect(heading()).toBe('Want help connecting them?')
    expect(option('Walk me through connecting them').textContent).toContain('Linear')
  })

  it('labels the messaging option as not official, next to team chat', () => {
    render({ initial: { ...emptyGuidedAnswers } })
    click(primary())
    click(primary())
    click(primary())

    const labels = [...container.querySelectorAll('[role="checkbox"] strong')].map(node => node.textContent)
    expect(labels.indexOf('WhatsApp')).toBe(labels.indexOf('Team chat') + 1)
    expect(option('WhatsApp').textContent).toContain('Not an official connection. Basil can set it up with you.')
  })

  it('goes back one question with the answer kept, and from the first question returns to the style choice', () => {
    render()
    type(container.querySelector<HTMLInputElement>('input')!, 'Ada')
    click(primary())
    expect(heading()).toBe('What do you do?')

    click(back())
    expect(heading()).toBe('What should I call you?')
    expect(container.querySelector<HTMLInputElement>('input')!.value).toBe('Ada')
    expect(onSwitchStyle).not.toHaveBeenCalled()

    click(back())

    expect(onSwitchStyle).toHaveBeenCalledTimes(1)
  })

  it('reopens on the last question when the person stepped back from the model screens, answers intact', () => {
    render({ startAtLastQuestion: true, initial: { ...emptyGuidedAnswers, toolIds: ['email'], connectChoice: 'later' } })

    expect(heading()).toBe('Want help connecting them?')
    expect(count()).toBe('Setup Preferences: step 5 of 7')
    expect(option("I'll do it later").getAttribute('aria-checked')).toBe('true')
  })

  it('says there is nothing to connect when no tools were picked, and Continue still finishes', () => {
    render({ startAtLastQuestion: true })

    expect(container.textContent).toContain('there is nothing to connect right now')
    expect(container.querySelectorAll('[role="radio"]')).toHaveLength(0)
    expect(primary().textContent).toBe('Continue')
    click(primary())

    expect(onFinished).toHaveBeenCalledTimes(1)
  })

  it('shows the trust line on the connect question so nothing reads as automatic', () => {
    render({ startAtLastQuestion: true, initial: { ...emptyGuidedAnswers, toolIds: ['email'] } })

    expect(container.querySelector('.guided-trust-line')!.textContent).toContain('asks your permission before it connects anything')
  })

  it('moves on when Enter is pressed in the name field, but not while a word is still being composed', () => {
    render()
    const input = container.querySelector<HTMLInputElement>('input')!
    type(input, 'Ada')

    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true })) })
    expect(heading()).toBe('What should I call you?')

    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(heading()).toBe('What do you do?')
  })

  it('offers no payment, trial, or plan wording anywhere in the questions', () => {
    render()
    const seen: string[] = []
    for (let question = 0; question < 5; question += 1) {
      seen.push(container.textContent!.toLowerCase())
      click(primary())
    }

    for (const text of seen) {
      expect(text).not.toMatch(/trial|subscription|upgrade|credit card|pricing|billing/)
    }
  })
})
