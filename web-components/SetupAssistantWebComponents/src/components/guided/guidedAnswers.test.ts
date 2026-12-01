import { describe, expect, it } from 'vitest'

import {
  emptyGuidedAnswers,
  guidedOtherGoal,
  guidedPreferredName,
  guidedProfileBasics,
  guidedProfileContext,
  guidedRoleLabel,
  hasGuidedGoals,
  hasGuidedTools,
  UNOFFICIAL_MESSAGING_SETUP_NOTE,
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
  MAX_OTHER_CHOICE_LENGTH,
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

describe('guided answers: free text and the unofficial messaging option', () => {
  it('hands the agent the typed goal and tool as the person\'s own words, squashed and capped', () => {
    const context = guidedProfileContext(answers({
      goalIds: ['email', 'other'],
      otherGoal: '  plan   <b>a</b> "launch" & more ',
      toolIds: ['other'],
      otherTool: 'x'.repeat(MAX_OTHER_CHOICE_LENGTH + 50),
    }))

    expect(context?.goals).toEqual(['Write and answer email faster'])
    expect(context?.other_goal).toBe('plan <b>a</b> "launch" & more')
    expect(context?.other_tools).toHaveLength(MAX_OTHER_CHOICE_LENGTH)
    expect(context?.tools).toBeUndefined()
  })

  it('ignores a blank or stale free-text answer, and does not count a bare Something else as answered', () => {
    expect(guidedProfileContext(answers({ goalIds: ['other'], otherGoal: '   ', toolIds: ['other'], otherTool: '' }))).toBeNull()
    expect(guidedProfileContext(answers({ goalIds: ['email'], otherGoal: 'left over', toolIds: ['email'], otherTool: 'left over' }))).toEqual({
      goals: ['Write and answer email faster'],
      tools: ['Email'],
    })
    expect(hasGuidedGoals(answers({ goalIds: ['other'], otherGoal: '' }))).toBe(false)
    expect(hasGuidedTools(answers({ toolIds: ['other'], otherTool: 'Figma' }))).toBe(true)
    expect(guidedOtherGoal(answers({ goalIds: ['email'], otherGoal: 'left over' }))).toBeUndefined()
  })

  it('includes the typed tool when the person wants to be walked through connecting', () => {
    const context = guidedProfileContext(answers({ toolIds: ['email', 'other'], otherTool: 'Linear', connectChoice: 'now' }))

    expect(context?.wants_connected).toEqual(['Email', 'Linear'])
  })

  it('gives the agent the set-it-up-yourself note only when the messaging option is picked', () => {
    const picked = guidedProfileContext(answers({ toolIds: ['whatsapp'], connectChoice: 'now' }))
    const notPicked = guidedProfileContext(answers({ toolIds: ['chat'] }))

    expect(picked?.tools).toEqual(['WhatsApp'])
    expect(picked?.setup_notes).toEqual([UNOFFICIAL_MESSAGING_SETUP_NOTE])
    expect(picked?.wants_connected).toEqual(['WhatsApp'])
    expect(UNOFFICIAL_MESSAGING_SETUP_NOTE).toContain('not an official Basil connection')
    expect(UNOFFICIAL_MESSAGING_SETUP_NOTE).toContain('register_local_mcp_server')
    expect(notPicked?.setup_notes).toBeUndefined()
  })

  it('keeps the goal catalog ordered: everyday admin, then product work, then code, then something else', () => {
    const ids = GUIDED_GOALS.map(goal => goal.id)

    expect(ids.indexOf('files')).toBeLessThan(ids.indexOf('product'))
    expect(ids.indexOf('product')).toBeLessThan(ids.indexOf('technical'))
    expect(ids[ids.length - 1]).toBe('other')
    expect(GUIDED_TOOLS[GUIDED_TOOLS.length - 1].id).toBe('other')
  })
})
