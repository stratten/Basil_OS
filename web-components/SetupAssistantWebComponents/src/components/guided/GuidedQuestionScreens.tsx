import type { KeyboardEvent } from 'react'

import {
  GUIDED_GOALS,
  GUIDED_ROLES,
  GUIDED_TOOLS,
  MAX_GUIDED_GOALS,
  MAX_OTHER_ROLE_LENGTH,
  MAX_PREFERRED_NAME_LENGTH,
  OTHER_ROLE_ID,
  type GuidedOption,
} from './guidedCatalog'
import type { GuidedConnectChoice } from './guidedAnswers'

function toggled(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter(existing => existing !== id) : [...ids, id]
}

interface NameQuestionProps {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
}

export function NameQuestion({ value, onChange, onSubmit }: NameQuestionProps) {
  const submitOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter confirms a word an input method is still composing, so it must not also move to the next question.
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      onSubmit()
    }
  }

  return (
    <div className="intro-step-body">
      <input
        className="guided-input"
        type="text"
        aria-label="What should I call you?"
        autoComplete="given-name"
        autoFocus
        maxLength={MAX_PREFERRED_NAME_LENGTH}
        placeholder="Your first name or a nickname"
        value={value}
        onChange={event => onChange(event.target.value)}
        onKeyDown={submitOnEnter}
      />
    </div>
  )
}

interface SingleChoiceProps {
  label: string
  options: readonly GuidedOption[]
  selectedId: string | null
  onSelect: (id: string) => void
}

function SingleChoice({ label, options, selectedId, onSelect }: SingleChoiceProps) {
  return (
    <div className="choice-list" role="radiogroup" aria-label={label}>
      {options.map(option => {
        const selected = selectedId === option.id
        return (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={selected}
            className={['choice-option', selected ? 'selected' : ''].join(' ').trim()}
            onClick={() => onSelect(option.id)}
          >
            <div>
              <strong>{option.label}</strong>
              {option.detail && <span>{option.detail}</span>}
            </div>
            <span className="choice-option-indicator" aria-hidden="true" />
          </button>
        )
      })}
    </div>
  )
}

interface RoleQuestionProps {
  roleId: string | null
  otherRole: string
  onRoleChange: (roleId: string) => void
  onOtherRoleChange: (value: string) => void
}

export function RoleQuestion({ roleId, otherRole, onRoleChange, onOtherRoleChange }: RoleQuestionProps) {
  return (
    <div className="intro-step-body">
      <SingleChoice label="What do you do?" options={GUIDED_ROLES} selectedId={roleId} onSelect={onRoleChange} />
      {roleId === OTHER_ROLE_ID && (
        <input
          className="guided-input"
          type="text"
          aria-label="Describe what you do"
          autoFocus
          maxLength={MAX_OTHER_ROLE_LENGTH}
          placeholder="For example, a nurse practitioner"
          value={otherRole}
          onChange={event => onOtherRoleChange(event.target.value)}
        />
      )}
    </div>
  )
}

interface MultiChoiceProps {
  label: string
  options: readonly GuidedOption[]
  selectedIds: readonly string[]
  limit?: number
  onChange: (ids: string[]) => void
}

function MultiChoice({ label, options, selectedIds, limit, onChange }: MultiChoiceProps) {
  const atLimit = limit !== undefined && selectedIds.length >= limit
  return (
    <div className="choice-list" role="group" aria-label={label}>
      {options.map(option => {
        const selected = selectedIds.includes(option.id)
        const blocked = atLimit && !selected
        return (
          <button
            key={option.id}
            type="button"
            role="checkbox"
            aria-checked={selected}
            aria-disabled={blocked || undefined}
            className={['choice-option', selected ? 'selected' : ''].join(' ').trim()}
            onClick={() => { if (!blocked) onChange(toggled(selectedIds, option.id)) }}
          >
            <div>
              <strong>{option.label}</strong>
              {option.detail && <span>{option.detail}</span>}
            </div>
            <span className="choice-option-indicator" aria-hidden="true" />
          </button>
        )
      })}
    </div>
  )
}

interface GoalsQuestionProps {
  goalIds: readonly string[]
  onChange: (ids: string[]) => void
}

export function GoalsQuestion({ goalIds, onChange }: GoalsQuestionProps) {
  return (
    <div className="intro-step-body">
      <p className="guided-count-hint" aria-live="polite">{goalIds.length} of {MAX_GUIDED_GOALS} chosen</p>
      <MultiChoice label="What would you like help with first?" options={GUIDED_GOALS} selectedIds={goalIds} limit={MAX_GUIDED_GOALS} onChange={onChange} />
    </div>
  )
}

interface ToolsQuestionProps {
  toolIds: readonly string[]
  onChange: (ids: string[]) => void
}

export function ToolsQuestion({ toolIds, onChange }: ToolsQuestionProps) {
  return (
    <div className="intro-step-body">
      <MultiChoice label="Where does your work happen?" options={GUIDED_TOOLS} selectedIds={toolIds} onChange={onChange} />
    </div>
  )
}

interface ConnectQuestionProps {
  toolIds: readonly string[]
  choice: GuidedConnectChoice | null
  onChange: (choice: GuidedConnectChoice) => void
}

const TRUST_LINE = 'Basil asks your permission before it connects anything, and you can disconnect any tool from Settings at any time.'

export function ConnectQuestion({ toolIds, choice, onChange }: ConnectQuestionProps) {
  const toolLabels = GUIDED_TOOLS.filter(tool => toolIds.includes(tool.id)).map(tool => tool.label)

  if (toolLabels.length === 0) {
    return (
      <div className="intro-step-body">
        <p className="guided-lede">You didn't pick any tools, so there is nothing to connect right now. You can ask me to connect something at any time.</p>
        <p className="guided-trust-line">{TRUST_LINE}</p>
      </div>
    )
  }

  const options: readonly GuidedOption[] = [
    { id: 'now', label: 'Walk me through connecting them', detail: `Starting with what matters most for you, from ${toolLabels.join(', ')}.` },
    { id: 'later', label: "I'll do it later", detail: 'Ask me any time, or add connections from Settings.' },
  ]

  return (
    <div className="intro-step-body">
      <SingleChoice label="Want help connecting your tools?" options={options} selectedId={choice} onSelect={id => onChange(id === 'now' ? 'now' : 'later')} />
      <p className="guided-trust-line">{TRUST_LINE}</p>
    </div>
  )
}
