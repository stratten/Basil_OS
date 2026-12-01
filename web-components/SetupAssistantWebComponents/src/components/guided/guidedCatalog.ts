// The fixed questions of the guided setup path: which screens exist, in what order, and the options each one offers.

export interface GuidedOption {
  id: string
  label: string
  detail?: string
}

export const GUIDED_STEP_IDS = ['name', 'role', 'goals', 'tools', 'connect'] as const
export type GuidedStepId = (typeof GUIDED_STEP_IDS)[number]

export const GUIDED_QUESTION_COUNT = GUIDED_STEP_IDS.length
// The two model screens (downloads, then how I think) follow the questions and continue the same count.
export const GUIDED_MODEL_STEP_COUNT = 2
export const GUIDED_TOTAL_STEP_COUNT = GUIDED_QUESTION_COUNT + GUIDED_MODEL_STEP_COUNT

export const MAX_GUIDED_GOALS = 3
export const MAX_PREFERRED_NAME_LENGTH = 80
export const MAX_OTHER_ROLE_LENGTH = 120
export const OTHER_ROLE_ID = 'other'
// The goals and tools lists end with the same free-text row the role list has.
export const OTHER_CHOICE_ID = 'other'
export const MAX_OTHER_CHOICE_LENGTH = 160
// Picking this tool hands the agent a note, because it is not an official connection.
export const UNOFFICIAL_MESSAGING_TOOL_ID = 'whatsapp'

export const GUIDED_ROLES: readonly GuidedOption[] = [
  { id: 'founder', label: 'Founder or executive' },
  { id: 'manager', label: 'Manager or team lead' },
  { id: 'engineer', label: 'Engineer or developer' },
  { id: 'designer', label: 'Designer or creative' },
  { id: 'marketing', label: 'Marketing or sales' },
  { id: 'operations', label: 'Operations or admin' },
  { id: 'student', label: 'Student or researcher' },
  { id: 'writer', label: 'Writer or consultant' },
  { id: OTHER_ROLE_ID, label: 'Something else' },
]

export const GUIDED_GOALS: readonly GuidedOption[] = [
  { id: 'email', label: 'Write and answer email faster' },
  { id: 'meetings', label: 'Prepare for meetings and follow up after them' },
  { id: 'research', label: 'Research and summarize things' },
  { id: 'planning', label: 'Plan my day and keep track of to-dos' },
  { id: 'documents', label: 'Draft documents and reports' },
  { id: 'delegate', label: 'Hand off longer tasks to run on their own' },
  { id: 'files', label: 'Organize my files and notes', detail: 'Everyday admin: tidying folders, renaming, filing.' },
  { id: 'product', label: 'Product and project work', detail: 'Specs, roadmaps, and tracking what ships, without writing code.' },
  { id: 'technical', label: 'Code and other technical work', detail: 'Writing, reviewing, and fixing code.' },
  { id: OTHER_CHOICE_ID, label: 'Something else' },
]

export const GUIDED_TOOLS: readonly GuidedOption[] = [
  { id: 'email', label: 'Email', detail: 'Gmail, Outlook, Apple Mail' },
  { id: 'calendar', label: 'Calendar', detail: 'Google Calendar, Outlook, Apple Calendar' },
  { id: 'chat', label: 'Team chat', detail: 'Slack, Teams' },
  { id: UNOFFICIAL_MESSAGING_TOOL_ID, label: 'WhatsApp', detail: 'Not an official connection. Basil can set it up with you.' },
  { id: 'docs', label: 'Docs and notes', detail: 'Notion, Google Docs, Apple Notes' },
  { id: 'code', label: 'Code and projects', detail: 'GitHub, GitLab' },
  { id: 'files', label: 'Files on this Mac', detail: 'Folders, PDFs, spreadsheets' },
  { id: 'browser', label: 'The web', detail: 'Research and web apps' },
  { id: OTHER_CHOICE_ID, label: 'Something else' },
]
