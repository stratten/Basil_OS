// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import SpeechMarkdown from './SpeechMarkdown'

const bridge = vi.hoisted(() => ({ openExternalUrl: vi.fn() }))
vi.mock('../../services/bridge', () => bridge);

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

function render(content: string, variant: 'user' | 'assistant' = 'assistant') {
  act(() => root.render(<SpeechMarkdown content={content} variant={variant} />))
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  bridge.openExternalUrl.mockClear()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('SpeechMarkdown', () => {
  it('renders headings, lists, emphasis, code and tables instead of showing the markup', () => {
    render('## Yesterday\n\n- **Pricing** call\n- Standup\n\n`npm test`\n\n| Name | Count |\n| --- | --- |\n| Meetings | 2 |')
    expect(container.querySelector('.home-markdown.home-markdown-assistant h2')?.textContent).toBe('Yesterday')
    expect(container.querySelectorAll('li')).toHaveLength(2)
    expect(container.querySelector('strong')?.textContent).toBe('Pricing')
    expect(container.querySelector('code')?.textContent).toBe('npm test')
    expect(container.querySelector('table th')?.textContent).toBe('Name')
    expect(container.textContent).not.toContain('##')
    expect(container.textContent).not.toContain('**')
  })

  it('keeps line breaks the way the Conversation window does', () => {
    render('First line\nSecond line')
    expect(container.querySelector('br')).not.toBeNull()
  })

  it('turns a model bullet glyph into a list', () => {
    render('• one\n• two')
    expect(container.querySelectorAll('li')).toHaveLength(2)
  })

  it('marks a person\'s line with the user variant', () => {
    render('What did I do yesterday', 'user')
    expect(container.querySelector('.home-markdown-user')?.textContent?.trim()).toBe('What did I do yesterday')
  })

  it('never lets markup run: script, frames and event handlers are removed', () => {
    render('hello <script>window.__pwned = true</script><img src=x onerror="window.__pwned = true"><iframe src="https://example.com"></iframe>')
    expect(container.querySelector('script, iframe, img')).toBeNull()
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined()
  })

  it('hands a web link to the Mac and does not navigate the pane', () => {
    render('See [the report](https://example.com/report).')
    const anchor = container.querySelector('a') as HTMLAnchorElement
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    act(() => { anchor.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(true)
    expect(bridge.openExternalUrl).toHaveBeenCalledWith('https://example.com/report')
  })

  it('refuses a link that is not a web or mail address', () => {
    render('[bad](javascript:alert(1)) and [file](file:///etc/passwd)')
    for (const anchor of Array.from(container.querySelectorAll('a'))) {
      act(() => { anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    }
    expect(bridge.openExternalUrl).not.toHaveBeenCalled()
  })

  it('shows plain text for an empty string without failing', () => {
    render('')
    expect(container.querySelector('.home-markdown')).not.toBeNull()
    expect(container.textContent).toBe('')
  })
})
