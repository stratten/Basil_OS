import { MicrophoneCircleIcon, MicrophoneMutedCircleIcon, PlayCircleIcon, SettingsCircleIcon, StopCircleIcon } from '@shared/windowChrome/CircleControlIcons'
import { canStartVoiceMode, canToggleMute, isRunning } from '../app/voiceModeText'
import type { VoiceModeController } from '../app/useVoiceMode'
import type { HostState, VoiceModeStatus } from '../types'
import { SETTINGS_DRAWER_ID } from './SettingsDrawer'

interface FooterControlsProps {
  host: HostState
  status: VoiceModeStatus | null
  controller: VoiceModeController
  settingsOpen: boolean
  onToggleSettings: () => void
}

/** The controls that are always in reach: settings, muting, and starting and stopping. Closing the window is the X in its title bar. */
export function FooterControls({ host, status, controller, settingsOpen, onToggleSettings }: FooterControlsProps) {
  const installed = status?.pack.state === 'installed'
  const running = isRunning(host)
  const enrolling = host.phase === 'enrolling'

  return (
    <footer className="vm-footer">
      {installed && (
        <button type="button" className="vm-button vm-button--with-icon" aria-expanded={settingsOpen} aria-controls={SETTINGS_DRAWER_ID} onClick={onToggleSettings}>
          <span className="vm-button-icon"><SettingsCircleIcon /></span>
          {settingsOpen ? 'Hide Settings' : 'Settings'}
        </button>
      )}
      <span className="vm-footer-spacer" />
      {installed && canToggleMute(host) && (
        <button type="button" className="vm-button vm-button--with-icon" aria-pressed={host.muted} onClick={host.muted ? controller.unmute : controller.mute}>
          <span className="vm-button-icon">{host.muted ? <MicrophoneMutedCircleIcon /> : <MicrophoneCircleIcon />}</span>
          {host.muted ? 'Unmute' : 'Mute'}
        </button>
      )}
      {installed && (running && !enrolling ? (
        <button type="button" className="vm-button vm-button--danger vm-button--with-icon" onClick={controller.stop}>
          <span className="vm-button-icon"><StopCircleIcon /></span>
          Stop Voice Mode
        </button>
      ) : (
        <button type="button" className="vm-button vm-button--primary vm-button--with-icon" disabled={!canStartVoiceMode(host, status, controller.busy)} onClick={controller.start}>
          <span className="vm-button-icon"><PlayCircleIcon /></span>
          Start Voice Mode
        </button>
      ))}
    </footer>
  )
}
