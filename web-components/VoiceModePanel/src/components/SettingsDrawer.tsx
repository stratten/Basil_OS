import CollapsibleRegion from '@shared/disclosure/CollapsibleRegion'
import type { VoiceModeController } from '../app/useVoiceMode'
import { isRunning } from '../app/voiceModeText'
import type { HostState, VoiceModeStatus } from '../types'
import { DownloadCard } from './DownloadCard'
import { ListeningCard } from './ListeningCard'
import { LogCard } from './LogCard'
import { ModelsCard } from './ModelsCard'
import { VoiceCard } from './VoiceCard'
import { VoiceprintCard } from './VoiceprintCard'

export const SETTINGS_DRAWER_ID = 'vm-settings-drawer'

interface SettingsDrawerProps {
  open: boolean
  host: HostState
  status: VoiceModeStatus
  controller: VoiceModeController
}

/** Every setting Voice Mode has, closed until the person opens it. The cards are self-contained, so they can move to the Settings window without change. */
export function SettingsDrawer({ open, host, status, controller }: SettingsDrawerProps) {
  const running = isRunning(host)
  return (
    <CollapsibleRegion expanded={open} id={SETTINGS_DRAWER_ID} className="vm-drawer">
      <div className="vm-drawer-content">
        <DownloadCard status={status} controller={controller} running={running} />
        <ListeningCard host={host} status={status} controller={controller} />
        <VoiceCard status={status} controller={controller} running={running} />
        <ModelsCard status={status} controller={controller} />
        <VoiceprintCard host={host} status={status} controller={controller} />
        <LogCard status={status} controller={controller} />
      </div>
    </CollapsibleRegion>
  )
}
