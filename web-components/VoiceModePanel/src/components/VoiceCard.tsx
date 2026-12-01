import { useEffect, useRef, useState } from 'react'
import { Switch } from '@shared/inputs/Switch'
import TokenizedSelect from '@shared/inputs/TokenizedSelect'
import { SPOKEN_APPROVALS_EXPLANATION, SPOKEN_APPROVALS_NEEDS_VOICEPRINT, voiceDisplayName } from '../app/voiceModeText'
import type { VoiceModeController } from '../app/useVoiceMode'
import type { VoiceModeStatus } from '../types'
import { Body, Card } from './Card'

interface VoiceCardProps {
  status: VoiceModeStatus
  controller: VoiceModeController
  running: boolean
}

const MIN_RATE = 0.7
const MAX_RATE = 1.3
const RATE_STEP = 0.05

export function VoiceCard({ status, controller, running }: VoiceCardProps) {
  const { settings } = status
  const [rateDraft, setRateDraft] = useState(settings.speech_rate)
  const editingRate = useRef(false)

  useEffect(() => {
    if (!editingRate.current) setRateDraft(settings.speech_rate)
  }, [settings.speech_rate])

  function commitRate(value: number) {
    editingRate.current = false
    controller.update({ speech_rate: Math.round(value / RATE_STEP) * RATE_STEP })
  }

  return (
    <Card title="Voice and announcements">
      <div className="vm-field">
        <span className="vm-field-label">Voice</span>
        <TokenizedSelect
          ariaLabel="Voice"
          value={settings.voice}
          options={status.voices.map((identifier) => ({ value: identifier, label: voiceDisplayName(identifier) }))}
          onValueChange={(voice) => controller.update({ voice })}
          disabled={controller.busy}
        />
      </div>
      <div className="vm-field">
        <label className="vm-field-label" htmlFor="vm-speech-rate">Speed {rateDraft.toFixed(2)}x</label>
        <input
          id="vm-speech-rate"
          className="vm-slider"
          type="range"
          min={MIN_RATE}
          max={MAX_RATE}
          step={RATE_STEP}
          value={rateDraft}
          onPointerDown={() => { editingRate.current = true }}
          onChange={(event) => {
            editingRate.current = true
            setRateDraft(Number(event.target.value))
          }}
          onPointerUp={(event) => commitRate(Number(event.currentTarget.value))}
          onKeyUp={(event) => commitRate(Number(event.currentTarget.value))}
        />
      </div>
      <div className="vm-actions">
        <button type="button" className="vm-button" disabled={running || controller.busy} onClick={controller.previewVoice}>
          Preview Voice
        </button>
      </div>
      <Switch
        id="vm-speak-completions"
        label="Read out task results and next options"
        checked={settings.speak_task_completions}
        disabled={controller.busy}
        onChange={(checked) => controller.update({ speak_task_completions: checked })}
      />
      <Switch
        id="vm-announce-approvals"
        label="Announce when a task needs your approval"
        checked={settings.announce_approvals}
        disabled={controller.busy}
        onChange={(checked) => controller.update({ announce_approvals: checked })}
      />
      <Switch
        id="vm-spoken-approvals"
        label="Let me approve simple commands by voice"
        checked={settings.spoken_approvals}
        disabled={controller.busy || (!status.enrolled && !settings.spoken_approvals)}
        onChange={(checked) => controller.update({ spoken_approvals: checked })}
      />
      <Body>{status.enrolled || settings.spoken_approvals ? SPOKEN_APPROVALS_EXPLANATION : SPOKEN_APPROVALS_NEEDS_VOICEPRINT}</Body>
    </Card>
  )
}
