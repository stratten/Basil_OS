import { useState } from 'react'

export type SetupFlavor = 'conversation_first' | 'guided_questions'

interface Props {
  onChoose: (flavor: SetupFlavor) => void
}

interface FlavorOption {
  id: SetupFlavor
  title: string
  detail: string
}

const FLAVOR_OPTIONS: readonly FlavorOption[] = [
  {
    id: 'conversation_first',
    title: 'Talk it through',
    detail: 'Choose how I think, then we finish setting up together in conversation, with a checklist you can watch fill in.',
  },
  {
    id: 'guided_questions',
    title: 'Answer a few questions',
    detail: 'One short question at a time about you and your work, then choose how I think. I use your answers to start in the right place.',
  },
]

/** The very first choice: which of the two setup styles to try. Nothing is chosen until the person picks, so neither style is favored. */
export function SetupFlavorChooser({ onChoose }: Props) {
  const [flavor, setFlavor] = useState<SetupFlavor | null>(null)

  return (
    <section className="phase-section welcome-intro flavor-chooser">
      <img className="welcome-intro-logo" src="/images/basil-logo.png" alt="" aria-hidden="true" />
      <p className="eyebrow">Setup assistant</p>
      <h2>Meet <span className="gradient-name">Basil</span>.</h2>
      <p className="welcome-intro-lead">How would you like to get started?</p>
      <div className="setup-path">
        <div className="choice-list setup-path-list" role="radiogroup" aria-label="How would you like to get started?">
          {FLAVOR_OPTIONS.map(option => {
            const selected = flavor === option.id
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={selected}
                className={['choice-option', 'setup-path-option', selected ? 'selected' : ''].join(' ').trim()}
                onClick={() => setFlavor(option.id)}
              >
                <div>
                  <strong>{option.title}</strong>
                  <span>{option.detail}</span>
                </div>
                <span className="choice-option-indicator" aria-hidden="true" />
              </button>
            )
          })}
        </div>
        <p className="quiet-note">You can switch to the other style from the next screen.</p>
        <div className="setup-path-footer">
          <button
            type="button"
            className="primary-button welcome-intro-primary"
            disabled={flavor === null}
            onClick={() => { if (flavor) onChoose(flavor) }}
          >
            Continue
          </button>
        </div>
      </div>
    </section>
  )
}
