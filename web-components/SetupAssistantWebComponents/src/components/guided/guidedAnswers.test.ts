import { describe, expect, it } from 'vitest'

import {
  emptyGuidedAnswers,
  guidedPreferredName,
  guidedProfileBasics,
  guidedProfileContext,
  guidedRoleLabel,
  type GuidedProfileAnswers,
} from './guidedAnswers'
import {
  GUIDED_GOALS,
  GUIDED_MODEL_STEP_COUNT,
  GUIDED_QUESTION_COUNT,
  GUIDED_ROLES,
  GUIDED_STEP_IDS,
  GUIDED_TOOLS,
  GUIDED_TOTAL_STEP_COUNT,
  MAX_PREFERRED_NAME_LENGTH,
} from './guidedCatalog'

function answers(changes: Partial<GuidedProfileAnswers>): GuidedProfileAnswers {
  return { ...emptyGuidedAnswers, ...changes }
}

describe('guided answers', () => {
  it('turns skipping every question into no context and no profile fields', () => {
    expect(guidedProfileContext(emptyGuidedAnswers)).toBeNull()
    expect(guidedProfileBasics(emptyGuidedAnswers)).toEqual({})
  })

  it('builds the agent context from labels, in catalog order rather than click order', () => {
    const context = guidedProfileContext(answers({
      preferredName: '  Ada   Lovelace ',
      roleId: 'engineer',
      goalIds: ['research', 'email'],
      toolIds: ['calendar', 'email'],
      connectChoice: 'now',
    }))

    expect(context).toEqual({
      preferred_name: 'Ada Lovelace',
      role: 'Engineer or developer',
      goals: ['Write and answer email faster', 'Research and summarize things'],
      tools: ['Email', 'Calendar'],
      wants_connected: ['Email', 'Calendar'],
    })
  })

  it('asks for no connections when the person chose to do it later or never answered', () => {
    const later = guidedProfileContext(answers({ toolIds: ['email'], connectChoice: 'later' }))
    const unanswered = guidedProfileContext(answers({ toolIds: ['email'], connectChoice: null }))

    expect(later).toEqual({ tools: ['Email'] })
    expect(unanswered).toEqual({ tools: ['Email'] })
  })

  it('ignores a stale connect choice once every tool is deselected', () => {
    expect(guidedProfileContext(answers({ toolIds: [], connectChoice: 'now' }))).toBeNull()
  })

  it('uses the typed role for something else, and drops it when the text is blank', () => {
    expect(guidedRoleLabel(answers({ roleId: 'other', otherRole: '  nurse   practitioner ' }))).toBe('nurse practitioner')
    expect(guidedRoleLabel(answers({ roleId: 'other', otherRole: '   ' }))).toBeUndefined()
    expect(guidedProfileContext(answers({ roleId: 'other', otherRole: '' }))).toBeNull()
  })

  it('ignores a role id that is not in the catalog', () => {
    expect(guidedRoleLabel(answers({ roleId: 'astronaut' }))).toBeUndefined()
  })

  it('caps an oversized name at the limit the profile accepts', () => {
    const name = guidedPreferredName(answers({ preferredName: 'n'.repeat(MAX_PREFERRED_NAME_LENGTH + 40) }))

    expect(name).toHaveLength(MAX_PREFERRED_NAME_LENGTH)
  })

  it('saves only the name and role to the profile, never goals or tools', () => {
    const basics = guidedProfileBasics(answers({ preferredName: 'Ada', roleId: 'founder', goalIds: ['email'], toolIds: ['email'] }))

    expect(basics).toEqual({ preferred_name: 'Ada', job_title: 'Founder or executive' })
  })

  it('omits a profile field that was skipped', () => {
    expect(guidedProfileBasics(answers({ preferredName: 'Ada' }))).toEqual({ preferred_name: 'Ada' })
    expect(guidedProfileBasics(answers({ roleId: 'student' }))).toEqual({ job_title: 'Student or researcher' })
  })

  it('keeps the catalog consistent: unique ids, one something-else role, and a count that includes the two model screens', () => {
    for (const options of [GUIDED_ROLES, GUIDED_GOALS, GUIDED_TOOLS]) {
      const ids = options.map(option => option.id)
      expect(new Set(ids).size).toBe(ids.length)
      expect(options.every(option => option.label.trim().length > 0)).toBe(true)
    }
    expect(GUIDED_ROLES.filter(role => role.id === 'other')).toHaveLength(1)
    expect(GUIDED_QUESTION_COUNT).toBe(GUIDED_STEP_IDS.length)
    expect(GUIDED_MODEL_STEP_COUNT).toBe(2)
    expect(GUIDED_TOTAL_STEP_COUNT).toBe(GUIDED_QUESTION_COUNT + 2)
  })
})
