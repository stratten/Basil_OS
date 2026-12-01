// What the guided questions collect, and the two shapes it is turned into: the context the setup agent reads, and the two profile fields saved straight away.

import {
  GUIDED_GOALS,
  GUIDED_ROLES,
  GUIDED_TOOLS,
  MAX_OTHER_CHOICE_LENGTH,
  MAX_OTHER_ROLE_LENGTH,
  MAX_PREFERRED_NAME_LENGTH,
  OTHER_CHOICE_ID,
  OTHER_ROLE_ID,
  UNOFFICIAL_MESSAGING_TOOL_ID,
  type GuidedOption,
} from './guidedCatalog'

export type GuidedConnectChoice = 'now' | 'later'

export interface GuidedProfileAnswers {
  preferredName: string
  roleId: string | null
  otherRole: string
  goalIds: string[]
  /** What the person typed for "Something else" in the goals list. Used only while that row is selected. */
  otherGoal: string
  toolIds: string[]
  /** What the person typed for "Something else" in the tools list. Used only while that row is selected. */
  otherTool: string
  connectChoice: GuidedConnectChoice | null
}

/** What the setup agent reads as `guided_profile`. Every field is omitted when it was not answered. */
export interface GuidedProfileContext {
  preferred_name?: string
  role?: string
  goals?: string[]
  tools?: string[]
  /** What the person typed for "Something else" in the goals list, in their own words. */
  other_goal?: string
  /** What the person typed for "Something else" in the tools list, in their own words. */
  other_tools?: string
  /** Short instructions from the setup screens that the agent follows as written. */
  setup_notes?: string[]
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
  otherGoal: '',
  toolIds: [],
  otherTool: '',
  connectChoice: null,
}

// Handed to the agent when the unofficial messaging option is picked. The app name comes from the person's pick and the screen's option text, never from the setup system prompt.
export const UNOFFICIAL_MESSAGING_SETUP_NOTE =
  'WhatsApp is not an official Basil connection. Do not offer it as a built-in connection or claim it is supported. When the person wants it, look for a local bridge that runs on this Mac and register it with register_local_mcp_server so the person approves it on an approval card.'

function squash(text: string): string {
  return text.split(/\s+/).filter(Boolean).join(' ')
}

function labelsFor(ids: readonly string[], options: readonly GuidedOption[]): string[] {
  return options.filter(option => ids.includes(option.id)).map(option => option.label)
}

export function guidedOtherGoal(answers: GuidedProfileAnswers): string | undefined {
  if (!answers.goalIds.includes(OTHER_CHOICE_ID)) return undefined
  return squash(answers.otherGoal).slice(0, MAX_OTHER_CHOICE_LENGTH) || undefined
}

export function guidedOtherTool(answers: GuidedProfileAnswers): string | undefined {
  if (!answers.toolIds.includes(OTHER_CHOICE_ID)) return undefined
  return squash(answers.otherTool).slice(0, MAX_OTHER_CHOICE_LENGTH) || undefined
}

/** A goal counts as answered when a listed goal is picked, or "Something else" is picked and described. */
export function hasGuidedGoals(answers: GuidedProfileAnswers): boolean {
  return answers.goalIds.some(id => id !== OTHER_CHOICE_ID) || guidedOtherGoal(answers) !== undefined
}

export function hasGuidedTools(answers: GuidedProfileAnswers): boolean {
  return answers.toolIds.some(id => id !== OTHER_CHOICE_ID) || guidedOtherTool(answers) !== undefined
}

/** The tool names to show and to hand the agent: listed labels in catalog order, then what the person typed. */
export function guidedToolLabels(answers: GuidedProfileAnswers): string[] {
  const listed = labelsFor(answers.toolIds.filter(id => id !== OTHER_CHOICE_ID), GUIDED_TOOLS)
  const other = guidedOtherTool(answers)
  return other ? [...listed, other] : listed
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
  const goals = labelsFor(answers.goalIds.filter(id => id !== OTHER_CHOICE_ID), GUIDED_GOALS)
  const otherGoal = guidedOtherGoal(answers)
  const tools = labelsFor(answers.toolIds.filter(id => id !== OTHER_CHOICE_ID), GUIDED_TOOLS)
  const otherTool = guidedOtherTool(answers)
  if (name) context.preferred_name = name
  if (role) context.role = role
  if (goals.length > 0) context.goals = goals
  if (otherGoal) context.other_goal = otherGoal
  if (tools.length > 0) context.tools = tools
  if (otherTool) context.other_tools = otherTool
  if (answers.toolIds.includes(UNOFFICIAL_MESSAGING_TOOL_ID)) context.setup_notes = [UNOFFICIAL_MESSAGING_SETUP_NOTE]
  if (answers.connectChoice === 'now' && hasGuidedTools(answers)) context.wants_connected = guidedToolLabels(answers)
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
