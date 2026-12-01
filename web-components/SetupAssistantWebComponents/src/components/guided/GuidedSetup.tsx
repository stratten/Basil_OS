import { useState } from 'react'

import { SetupStepActions } from '@/components/layout/SetupStepActions'

import { guidedPreferredName, guidedRoleLabel, hasGuidedGoals, hasGuidedTools, type GuidedProfileAnswers } from './guidedAnswers'
import { GUIDED_STEP_IDS, GUIDED_TOTAL_STEP_COUNT, type GuidedStepId } from './guidedCatalog'
import { ConnectQuestion, GoalsQuestion, NameQuestion, RoleQuestion, ToolsQuestion } from './GuidedQuestionScreens'

interface Props {
  /** The answers so far. The parent owns them, so going back to the model screens and returning loses nothing. */
  answers: GuidedProfileAnswers
  onAnswersChange: (answers: GuidedProfileAnswers) => void
  /** Reopens on the last question, for a person who stepped back from the model screens. */
  startAtLastQuestion: boolean
  /** Called when the last question is continued or skipped. */
  onFinished: (answers: GuidedProfileAnswers) => void
  /** Called by Back on the first question, to return to the choice between the two setup styles. */
  onSwitchStyle: () => void
}

const STEP_COPY: Record<GuidedStepId, { title: string; why: string }> = {
  name: { title: 'What should I call you?', why: "I'll use it when I talk to you. It's saved in your Basil profile on this Mac." },
  role: { title: 'What do you do?', why: 'This tells me what to suggest first. I save it to your profile too.' },
  goals: { title: 'What would you like help with first?', why: "Pick up to three. I'll start from these instead of showing you a long menu." },
  tools: { title: 'Where does your work happen?', why: 'Pick whatever you use. I only use this to know what to offer, and nothing connects yet.' },
  connect: { title: 'Want help connecting them?', why: 'I can walk you through it one tool at a time, and you approve each connection.' },
}

function isAnswered(stepId: GuidedStepId, answers: GuidedProfileAnswers): boolean {
  switch (stepId) {
    case 'name': return guidedPreferredName(answers) !== undefined
    case 'role': return guidedRoleLabel(answers) !== undefined
    case 'goals': return hasGuidedGoals(answers)
    case 'tools': return hasGuidedTools(answers)
    // With no tools picked there is nothing to ask, so the screen only informs and Continue is the natural action.
    case 'connect': return answers.connectChoice !== null || !hasGuidedTools(answers)
  }
}

/** The fixed question screens of the guided setup path, one at a time, each skippable. */
export function GuidedSetup({ answers, onAnswersChange, startAtLastQuestion, onFinished, onSwitchStyle }: Props) {
  const [stepIndex, setStepIndex] = useState(startAtLastQuestion ? GUIDED_STEP_IDS.length - 1 : 0)
  const stepId = GUIDED_STEP_IDS[stepIndex]
  const copy = STEP_COPY[stepId]
  const isLast = stepIndex === GUIDED_STEP_IDS.length - 1
  const answered = isAnswered(stepId, answers)

  const goNext = () => {
    if (isLast) onFinished(answers)
    else setStepIndex(stepIndex + 1)
  }

  const goBack = () => {
    if (stepIndex === 0) onSwitchStyle()
    else setStepIndex(stepIndex - 1)
  }

  const update = (changes: Partial<GuidedProfileAnswers>) => onAnswersChange({ ...answers, ...changes })

  return (
    <section className="phase-section intro-privacy guided-setup">
      <h2>{copy.title}</h2>
      <p className="guided-lede">{copy.why}</p>

      <div className="intro-step" key={stepId} aria-live="polite">
        {stepId === 'name' && (
          <NameQuestion value={answers.preferredName} onChange={preferredName => update({ preferredName })} onSubmit={goNext} />
        )}
        {stepId === 'role' && (
          <RoleQuestion
            roleId={answers.roleId}
            otherRole={answers.otherRole}
            onRoleChange={roleId => update({ roleId })}
            onOtherRoleChange={otherRole => update({ otherRole })}
          />
        )}
        {stepId === 'goals' && (
          <GoalsQuestion
            goalIds={answers.goalIds}
            otherGoal={answers.otherGoal}
            onChange={goalIds => update({ goalIds })}
            onOtherGoalChange={otherGoal => update({ otherGoal })}
          />
        )}
        {stepId === 'tools' && (
          <ToolsQuestion
            toolIds={answers.toolIds}
            otherTool={answers.otherTool}
            onChange={toolIds => update({ toolIds })}
            onOtherToolChange={otherTool => update({ otherTool })}
          />
        )}
        {stepId === 'connect' && (
          <ConnectQuestion answers={answers} choice={answers.connectChoice} onChange={connectChoice => update({ connectChoice })} />
        )}
      </div>

      <SetupStepActions>
        <button type="button" className="intro-step-back" onClick={goBack}>
          ← Back
        </button>
        <p className="intro-step-count" aria-live="polite">
          Setup Preferences: step {stepIndex + 1} of {GUIDED_TOTAL_STEP_COUNT}
        </p>
        <button type="button" className="primary-button intro-step-primary" onClick={goNext}>
          {answered ? 'Continue' : 'Skip for now'}
        </button>
      </SetupStepActions>
    </section>
  )
}
