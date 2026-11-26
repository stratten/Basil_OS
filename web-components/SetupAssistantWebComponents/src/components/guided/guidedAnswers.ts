// What the guided questions collect, and the two shapes it is turned into: the context the setup agent reads, and the two profile fields saved straight away.

import {
  GUIDED_GOALS,
  GUIDED_ROLES,
  GUIDED_TOOLS,
  MAX_OTHER_ROLE_LENGTH,
  MAX_PREFERRED_NAME_LENGTH,
  OTHER_ROLE_ID,
  type GuidedOption,
} from './guidedCatalog'

export type GuidedConnectChoice = 'now' | 'later'

export interface GuidedProfileAnswers {
  preferredName: string
  roleId: string | null
  otherRole: string
  goalIds: string[]
  toolIds: string[]
  connectChoice: GuidedConnectChoice | null
}

/** What the setup agent reads as `guided_profile`. Every field is omitted when it was not answered. */
export interface GuidedProfileContext {
  preferred_name?: string
  role?: string
  goals?: string[]
  tools?: string[]
  /** The tools the person asked to be walked through connecting. Present only when they chose to do it now. */
  wants_connected?: string[]
}

/** The two fields saved to the profile. Omitted fields change nothing on the backend. */
export interface GuidedProfileBasics {
  preferred_name?: string
  job_title?: string
}

export const emptyGuidedAnswers: GuidedProfileAnswers = {
  preferredName: '',
  roleId: null,
  otherRole: '',
  goalIds: [],
  toolIds: [],
  connectChoice: null,
}

function squash(text: string): string {
  return text.split(/\s+/).filter(Boolean).join(' ')
}

function labelsFor(ids: readonly string[], options: readonly GuidedOption[]): string[] {
  return options.filter(option => ids.includes(option.id)).map(option => option.label)
}

export function guidedPreferredName(answers: GuidedProfileAnswers): string | undefined {
  return squash(answers.preferredName).slice(0, MAX_PREFERRED_NAME_LENGTH) || undefined
}

export function guidedRoleLabel(answers: GuidedProfileAnswers): string | undefined {
  if (answers.roleId === null) return undefined
  if (answers.roleId === OTHER_ROLE_ID) return squash(answers.otherRole).slice(0, MAX_OTHER_ROLE_LENGTH) || undefined
  return GUIDED_ROLES.find(role => role.id === answers.roleId)?.label
}

/** The agent-facing summary, or null when every question was skipped. Labels are in catalog order, not click order. */
export function guidedProfileContext(answers: GuidedProfileAnswers): GuidedProfileContext | null {
  const context: GuidedProfileContext = {}
  const name = guidedPreferredName(answers)
  const role = guidedRoleLabel(answers)
  const goals = labelsFor(answers.goalIds, GUIDED_GOALS)
  const tools = labelsFor(answers.toolIds, GUIDED_TOOLS)
  if (name) context.preferred_name = name
  if (role) context.role = role
  if (goals.length > 0) context.goals = goals
  if (tools.length > 0) {
    context.tools = tools
    if (answers.connectChoice === 'now') context.wants_connected = tools
  }
  return Object.keys(context).length > 0 ? context : null
}

export function guidedProfileBasics(answers: GuidedProfileAnswers): GuidedProfileBasics {
  const basics: GuidedProfileBasics = {}
  const name = guidedPreferredName(answers)
  const role = guidedRoleLabel(answers)
  if (name) basics.preferred_name = name
  if (role) basics.job_title = role
  return basics
}
