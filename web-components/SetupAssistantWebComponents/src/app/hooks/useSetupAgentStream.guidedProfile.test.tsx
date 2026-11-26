// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { initialState, reducer } from '@/state/setupAssistantStore/reducer'

import { type SetupAgentStreamApi, useSetupAgentStream } from './useSetupAgentStream'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root
let api: SetupAgentStreamApi | null = null

function Harness({ guidedProfile = null }: { guidedProfile?: typeof initialState.guidedProfile }) {
  const store = {
    state: {
      ...initialState,
      guidedProfile,
      setupAgentModelAccess: { mode: 'local', resolved: true },
    },
  }
  api = useSetupAgentStream({ store: store as never })
  return null
}

beforeEach(() => {
  api = null
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

describe('guided profile in the setup agent request', () => {
  it('starts empty and is set by the guided questions, and can be cleared', () => {
    expect(initialState.guidedProfile).toBeNull()
    const answered = reducer(initialState, { type: 'set_guided_profile', guidedProfile: { preferred_name: 'Ada', goals: ['Research and summarize things'] } })
    expect(answered.guidedProfile).toEqual({ preferred_name: 'Ada', goals: ['Research and summarize things'] })
    expect(reducer(answered, { type: 'set_guided_profile', guidedProfile: null }).guidedProfile).toBeNull()
  })

  it('sends what the person answered with every turn', () => {
    const guidedProfile = { preferred_name: 'Ada', role: 'Engineer or developer', tools: ['Email'], wants_connected: ['Email'] }
    act(() => { root.render(<Harness guidedProfile={guidedProfile} />) })

    expect(api!.buildRequest('hello', undefined, 'agent_synthesis', 'conversation').current_step_context.guided_profile).toEqual(guidedProfile)
  })

  it('omits the key entirely on the conversation-first path', () => {
    act(() => { root.render(<Harness />) })

    expect('guided_profile' in api!.buildRequest('hello').current_step_context).toBe(false)
  })

  it('does not disturb the interaction style or imported context in the same request', () => {
    act(() => { root.render(<Harness guidedProfile={{ preferred_name: 'Ada' }} />) })
    const context = api!.buildRequest('hello').current_step_context

    expect(context.interaction_style).toEqual([])
    expect('imported_context' in context).toBe(false)
  })
})
