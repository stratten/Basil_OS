// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { IntroAndPrivacy } from './IntroAndPrivacy'

let container: HTMLElement
let root: Root
let fetchMock: ReturnType<typeof vi.fn>

function jsonResponse(body: unknown) {
  return { ok: true, text: vi.fn().mockResolvedValue(JSON.stringify(body)) }
}

function installFetch() {
  fetchMock.mockImplementation((path: string) => {
    if (path === '/setup-assistant/model-access/options') {
      return Promise.resolve(jsonResponse({
        options: [{ mode: 'local', available: true, requires_provider_key_input: false, local_model_id: 'phi2-2.7b' }],
      }))
    }
    return Promise.resolve(jsonResponse({
      status: 'success',
      settings: { memory_after_task_enabled: false, skill_after_task_enabled: false },
    }))
  })
}

async function renderIntro(props: Partial<ComponentProps<typeof IntroAndPrivacy>>) {
  await act(async () => {
    root.render(
      <IntroAndPrivacy
        selectedModelAccess={{ mode: 'local', local_model_id: 'phi2-2.7b', resolved: true }}
        onSelectModelAccess={vi.fn()}
        onContinue={vi.fn()}
        {...props}
      />,
    )
    await Promise.resolve()
  })
}

const continueButton = () => container.querySelector<HTMLButtonElement>('.intro-step-primary')!
const pathsFetched = () => fetchMock.mock.calls.map(([path]) => String(path))

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  window.matchMedia = vi.fn().mockReturnValue({ matches: true })
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  installFetch()
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  vi.unstubAllGlobals()
})

describe('IntroAndPrivacy with the shortened steps', () => {
  it('shows only the downloads and model steps, counts them as two, and finishes from the model step', async () => {
    const onContinue = vi.fn()
    await renderIntro({ steps: ['downloads', 'model'], onContinue })

    expect(container.querySelector('h3')?.textContent).toBe('Model downloads')
    expect(container.querySelector('.intro-step-dots')?.getAttribute('aria-label')).toBe('Step 1 of 2')
    act(() => { continueButton().click() })
    expect(container.querySelector('h3')?.textContent).toBe('Choose where my thinking happens')
    expect(container.querySelector('.intro-step-dots')?.getAttribute('aria-label')).toBe('Step 2 of 2')
    expect(container.querySelectorAll('.intro-capture-toggle')).toHaveLength(0)

    await act(async () => {
      continueButton().click()
      await Promise.resolve()
    })

    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(onContinue).toHaveBeenCalledWith('')
  })

  it('never reads or writes memory settings or the style catalog without the steps that use them', async () => {
    await renderIntro({ steps: ['downloads', 'model'] })
    act(() => { continueButton().click() })
    await act(async () => {
      continueButton().click()
      await Promise.resolve()
    })

    const paths = pathsFetched()
    expect(paths).not.toContain('/settings/memory-intelligence')
    expect(paths).not.toContain('/setup-assistant/interaction-style')
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')).toBe(false)
  })

  it('replaces the dots with a text count that continues an earlier count', async () => {
    await renderIntro({ steps: ['downloads', 'model'], stepNumbering: { offset: 5, total: 7 } })

    expect(container.querySelector('.intro-step-dots')).toBeNull()
    expect(container.querySelector('.intro-step-count')?.textContent).toBe('Setup Preferences: step 6 of 7')
    act(() => { continueButton().click() })
    expect(container.querySelector('.intro-step-count')?.textContent).toBe('Setup Preferences: step 7 of 7')
  })

  it('opens on the model step when asked to and the step is shown, and on the first step when it is not', async () => {
    await renderIntro({ steps: ['downloads', 'model'], initialStep: 'model' })
    expect(container.querySelector('h3')?.textContent).toBe('Choose where my thinking happens')

    act(() => { root.unmount() })
    root = createRoot(container)
    await renderIntro({ steps: ['model'], initialStep: 'downloads' })
    expect(container.querySelector('h3')?.textContent).toBe('Choose where my thinking happens')
  })

  it('goes back to the first screen from the first shortened step', async () => {
    const onBackToStart = vi.fn()
    await renderIntro({ steps: ['downloads', 'model'], onBackToStart })

    act(() => { container.querySelector<HTMLButtonElement>('.intro-step-back')!.click() })

    expect(onBackToStart).toHaveBeenCalledTimes(1)
  })
})
