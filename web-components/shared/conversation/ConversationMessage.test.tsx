// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import ConversationMessage from './ConversationMessage'
import ConversationTaskCard from './ConversationTaskCard'

vi.mock('@shared/bubble/AnimatedBubble', async () => {
  const { createElement } = await import('react')
  return { default: (props: { baseColor: string }) => createElement('div', { 'data-testid': 'bubble', 'data-base': props.baseColor }) }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

const render = (node: ReactNode) => act(() => root.render(node))

describe('ConversationMessage', () => {
  it('puts Basil on the left behind a "B" chip and keeps the bubble, footer and label', () => {
    render(<ConversationMessage role="assistant" label="Basil at 2:14 PM" bubble={<p>Done.</p>} footer={<time>2:14 PM</time>} />)

    const article = container.querySelector('article')!
    expect(article.className).toContain('conversation-message--assistant')
    expect(article.getAttribute('aria-label')).toBe('Basil at 2:14 PM')
    const chip = container.querySelector('.conversation-message__icon')!
    expect(chip.textContent).toBe('B')
    expect(chip.getAttribute('aria-hidden')).toBe('true')
    expect(article.firstElementChild).toBe(chip)
    expect(container.querySelector('.conversation-message__bubble')?.textContent).toBe('Done.')
    expect(container.querySelector('.conversation-message__footer')?.textContent).toBe('2:14 PM')
  })

  it('puts the person on the right behind a person chip and no "B"', () => {
    render(<ConversationMessage role="user" label="You at 2:14 PM" bubble={<p>Hello</p>} />)

    const article = container.querySelector('article')!
    expect(article.className).toContain('conversation-message--user')
    expect(container.querySelector('.conversation-message__icon--person svg')).not.toBeNull()
    expect(article.lastElementChild).toBe(container.querySelector('.conversation-message__icon--person'))
    expect(container.textContent).not.toContain('B')
    expect(container.querySelector('.conversation-message__footer')).toBeNull()
  })

  it('draws no bubble for a turn that is only a card, and keeps the card above where the bubble would be', () => {
    render(<ConversationMessage role="assistant" label="Basil" above={<span data-testid="card" />} />)

    expect(container.querySelector('.conversation-message__bubble')).toBeNull()
    expect(container.querySelector('[data-testid="card"]')).not.toBeNull()
  })
})

describe('ConversationTaskCard', () => {
  const steps = [{ key: 'a', text: 'Reading the notes' }, { key: 'b', text: 'Writing the summary' }]

  it('shows the live bubble while a task runs, with its status, latest steps and a link that opens it', () => {
    const onOpen = vi.fn()
    render(<ConversationTaskCard lifecycle="running" label="Summarize the notes" detail="Working" steps={steps} openLabel="Open task" onOpen={onOpen} />)

    const card = container.querySelector('.conversation-task-card')!
    expect(card.getAttribute('role')).toBe('status')
    expect(card.querySelector('[data-testid="bubble"]')?.getAttribute('data-base')).toBe('var(--processing-base)')
    expect(card.querySelector('.conversation-task-card__label')?.textContent).toBe('Summarize the notes')
    expect(card.querySelector('.conversation-task-card__detail')?.textContent).toBe('Working')
    expect([...card.querySelectorAll('.conversation-task-card__steps li')].map((item) => item.textContent)).toEqual(['Reading the notes', 'Writing the summary'])
    act(() => card.querySelector<HTMLButtonElement>('button')!.click())
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('announces a task that needs the person as an alert in the amber treatment', () => {
    render(<ConversationTaskCard lifecycle="running" needsAttention label="Send the email" detail="Needs attention" openLabel="Open task" onOpen={() => {}} />)

    const card = container.querySelector('.conversation-task-card')!
    expect(card.getAttribute('role')).toBe('alert')
    expect(card.className).toContain('conversation-task-card--attention')
    expect(card.querySelector('[data-testid="bubble"]')?.getAttribute('data-base')).toBe('var(--warning-base)')
  })

  it('swaps the bubble for a glyph once the task ends, and draws no steps when it has none', () => {
    for (const [lifecycle, glyph] of [['completed', '\u2713'], ['failed', '!'], ['canceled', '\u29B8']] as const) {
      render(<ConversationTaskCard lifecycle={lifecycle} label="Task" openLabel="Open task" onOpen={() => {}} />)

      expect(container.querySelector('[data-testid="bubble"]')).toBeNull()
      expect(container.querySelector('.conversation-task-card__glyph')?.textContent).toBe(glyph)
      expect(container.querySelector('.conversation-task-card__steps')).toBeNull()
      expect(container.querySelector('.conversation-task-card__detail')).toBeNull()
    }
  })
})

describe('ConversationMessage identity and extras', () => {
  it('exposes the message id, marks a streamed reply stable, and places extras between the bubble and the footer', () => {
    render(
      <ConversationMessage
        role="assistant"
        label="Basil at 2:14 PM"
        messageId="message-7"
        streamStable
        bubble="Hello"
        below={<div className="extras">report.pdf</div>}
        footer="2:14 PM"
      />,
    )

    const article = container.querySelector('article')
    expect(article?.getAttribute('data-message-id')).toBe('message-7')
    expect(article?.classList.contains('conversation-message--stream-stable')).toBe(true)
    const order = Array.from(container.querySelector('.conversation-message__column')?.children ?? []).map((node) => node.className)
    expect(order).toEqual(['conversation-message__bubble', 'extras', 'conversation-message__footer'])
  })

  it('leaves out the id and the stable marker when they are not given', () => {
    render(<ConversationMessage role="user" label="You at 2:14 PM" bubble="Hi" />)

    const article = container.querySelector('article')
    expect(article?.hasAttribute('data-message-id')).toBe(false)
    expect(article?.classList.contains('conversation-message--stream-stable')).toBe(false)
  })
  it('draws a card Basil turn with a header band, the app icon beside it, and the bubble in the body', () => {
    render(<ConversationMessage role="assistant" presentation="card" bandLabel="Basil" bandActions={<button type="button">Copy</button>} label="Basil at 2:14 PM" bubble={<p>Done.</p>} footer={<time>2:14 PM</time>} />)

    expect(container.querySelector('.conversation-message--card')).not.toBeNull()
    expect(container.querySelector('.conversation-message__icon')).toBeNull()
    const avatar = container.querySelector('.conversation-message__avatar--basil')!
    expect(avatar.getAttribute('aria-hidden')).toBe('true')
    expect(avatar.querySelector('img')?.getAttribute('alt')).toBe('')
    expect(container.querySelector('article')?.firstElementChild).toBe(avatar)
    const bubble = container.querySelector('.conversation-message__bubble')!
    expect(bubble.querySelector('.conversation-message__band-label')?.textContent).toBe('Basil')
    expect(bubble.querySelector('.conversation-message__band button')?.textContent).toBe('Copy')
    expect(bubble.querySelector('.conversation-message__body')?.textContent).toBe('Done.')
    expect(container.querySelector('.conversation-message__footer')?.textContent).toBe('2:14 PM')
  })

  it('draws a card person turn with a portrait on the right and no band', () => {
    render(<ConversationMessage role="user" presentation="card" label="You at 2:14 PM" bubble={<p>Hi</p>} />)

    expect(container.querySelector('.conversation-message__icon--person')).toBeNull()
    const avatar = container.querySelector('.conversation-message__avatar--person')!
    expect(avatar.querySelector('svg')).not.toBeNull()
    expect(container.querySelector('article')?.lastElementChild).toBe(avatar)
    expect(container.querySelector('.conversation-message__band')).toBeNull()
    expect(container.querySelector('.conversation-message__bubble')?.textContent).toBe('Hi')
  })

  it('draws no card for a card Basil turn that has no bubble, such as a turn that is only a task card', () => {
    render(<ConversationMessage role="assistant" presentation="card" label="Basil" above={<div className="extras" />} />)

    expect(container.querySelector('.conversation-message__bubble')).toBeNull()
    expect(container.querySelector('.conversation-message__band')).toBeNull()
    expect(container.querySelector('.conversation-message__avatar--basil')).not.toBeNull()
  })
})
