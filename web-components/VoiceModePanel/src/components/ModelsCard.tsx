import ReasoningModelPicker from '@shared/inputs/ReasoningModelPicker'
import {
  ALL_ROLES_LABEL,
  ALL_ROLES_MIXED_LABEL,
  AUTOMATIC_LABEL,
  MODELS_INTRO,
  MODELS_UNAVAILABLE,
  MODEL_ROLE_TEXT,
  UNAVAILABLE_MODEL_NOTE,
  unavailableModelLabel,
} from '../app/voiceModeText'
import type { VoiceModeController } from '../app/useVoiceMode'
import type { ModelRole, ReasoningModelOption, VoiceModeStatus } from '../types'
import { Body, Card } from './Card'

interface ModelsCardProps {
  status: VoiceModeStatus
  controller: VoiceModeController
}

const ROLES: readonly ModelRole[] = ['listening_model', 'orchestrator_model']
/** An empty setting means Automatic, which is a model on this Mac. */
const AUTOMATIC = ''

export function ModelsCard({ status, controller }: ModelsCardProps) {
  const { settings } = status
  const { reasoningModels, reasoningModelsError } = controller
  const models = reasoningModels ?? []
  const chosen = ROLES.map((role) => settings[role])
  const allSame = chosen.every((value) => value === chosen[0])
  const disabled = controller.busy || reasoningModels === null

  function optionOf(modelId: string): ReasoningModelOption | undefined {
    return models.find((model) => model.id === modelId)
  }

  /** A model that was chosen and can no longer be used is named in the trigger, so a stored choice is never shown as Automatic. */
  function isUnavailable(modelId: string): boolean {
    return modelId !== AUTOMATIC && reasoningModels !== null && reasoningModelsError === null && optionOf(modelId) === undefined
  }

  return (
    <Card title="Models">
      <Body>{MODELS_INTRO}</Body>
      {reasoningModelsError && <Body strong>{MODELS_UNAVAILABLE}</Body>}
      <div className="vm-role">
        <div className="vm-field">
          <span className="vm-field-label">{ALL_ROLES_LABEL}</span>
          <ReasoningModelPicker
            models={models}
            selectedModelId={allSame && chosen[0] !== AUTOMATIC ? chosen[0] : undefined}
            disabled={disabled}
            ariaLabel="Model for both"
            clearOptionLabel={AUTOMATIC_LABEL}
            triggerLabel={!allSame ? ALL_ROLES_MIXED_LABEL : isUnavailable(chosen[0]) ? unavailableModelLabel(chosen[0]) : undefined}
            onModelChange={(modelId) => controller.update({ listening_model: modelId ?? AUTOMATIC, orchestrator_model: modelId ?? AUTOMATIC })}
          />
        </div>
      </div>
      {ROLES.map((role) => {
        const text = MODEL_ROLE_TEXT[role]
        const modelId = settings[role]
        const option = optionOf(modelId)
        const unavailable = isUnavailable(modelId)
        return (
          <div className="vm-role" key={role}>
            <div className="vm-field">
              <span className="vm-field-label">{text.label}</span>
              <ReasoningModelPicker
                models={models}
                selectedModelId={modelId === AUTOMATIC ? undefined : modelId}
                disabled={disabled}
                ariaLabel={`Model for ${text.label.toLowerCase()}`}
                clearOptionLabel={AUTOMATIC_LABEL}
                triggerLabel={unavailable ? unavailableModelLabel(modelId) : undefined}
                onModelChange={(next) => controller.update({ [role]: next ?? AUTOMATIC })}
              />
            </div>
            <Body>{text.description}</Body>
            {option !== undefined && option.category !== 'local' && <Body strong>{text.providerWarning(option.display_name || option.name)}</Body>}
            {unavailable && <Body strong>{UNAVAILABLE_MODEL_NOTE}</Body>}
          </div>
        )
      })}
    </Card>
  )
}
