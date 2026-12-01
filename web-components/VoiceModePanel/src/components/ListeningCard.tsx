import { AMBIENT_WITHOUT_VOICEPRINT_WARNING, ambientBlockerText, isAmbient, routeDescription } from '../app/voiceModeText'
import type { VoiceModeController } from '../app/useVoiceMode'
import type { EntryMode, HostState, VoiceModeStatus, VoiceRouteOverride } from '../types'
import { Body, Card } from './Card'

interface ListeningCardProps {
  host: HostState
  status: VoiceModeStatus
  controller: VoiceModeController
}

const MODES: ReadonlyArray<{ value: EntryMode; title: string; detail: string }> = [
  { value: 'wake_word', title: 'Wake word', detail: 'Basil responds when you address it by name, for example "Hey Basil".' },
  {
    value: 'ambient',
    title: 'Ambient',
    detail: 'Basil listens for speech meant for it, with no wake word. With a voiceprint it responds only to your voice. Headphones are strongly recommended.',
  },
]

const ROUTES: ReadonlyArray<{ value: VoiceRouteOverride; title: string }> = [
  { value: 'automatic', title: 'Automatic' },
  { value: 'headphones', title: 'Headphones' },
  { value: 'speaker', title: 'Speakers' },
]

export function ListeningCard({ host, status, controller }: ListeningCardProps) {
  const blockers = ambientBlockerText(status)
  const startBlockedByAmbient = isAmbient(status) && !status.capabilities.ambient_allowed

  return (
    <Card title="Listening">
      <div className="vm-radio-group" role="radiogroup" aria-label="How Voice Mode listens">
        {MODES.map((mode) => {
          const selected = (mode.value === 'ambient') === isAmbient(status)
          const enabled = mode.value === 'wake_word' || status.capabilities.ambient_allowed
          return (
            <button
              key={mode.value}
              type="button"
              role="radio"
              aria-checked={selected}
              className={selected ? 'vm-radio vm-radio--selected' : 'vm-radio'}
              disabled={!enabled || controller.busy}
              onClick={() => controller.update({ entry_mode: mode.value })}
            >
              <span className="vm-radio-mark" aria-hidden="true" />
              <span className="vm-radio-text">
                <span className="vm-radio-title">{mode.title}</span>
                <span className="vm-radio-detail">{mode.detail}</span>
              </span>
            </button>
          )
        })}
      </div>
      {blockers && <Body strong>Ambient is unavailable: {blockers}{startBlockedByAmbient ? ' Choose Wake word to start Voice Mode.' : ''}</Body>}
      {isAmbient(status) && !status.enrolled && !blockers && <Body strong>{AMBIENT_WITHOUT_VOICEPRINT_WARNING}</Body>}
      <h3 className="vm-subtitle">Audio output</h3>
      <div className="vm-segmented" role="radiogroup" aria-label="Audio output">
        {ROUTES.map((route) => (
          <button
            key={route.value}
            type="button"
            role="radio"
            aria-checked={host.routeOverride === route.value}
            className={host.routeOverride === route.value ? 'vm-segment vm-segment--selected' : 'vm-segment'}
            onClick={() => controller.setRouteOverride(route.value)}
          >
            {route.title}
          </button>
        ))}
      </div>
      <Body>{routeDescription(host.route)}</Body>
    </Card>
  )
}
