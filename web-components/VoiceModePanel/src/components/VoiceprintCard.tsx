import { useState } from 'react'
import { InlineDeleteConfirm } from '@shared/dialogs/InlineDeleteConfirm'
import { DownloadProgress } from '@shared/status/DownloadProgress'
import { isRunning } from '../app/voiceModeText'
import type { VoiceModeController } from '../app/useVoiceMode'
import type { HostState, VoiceModeStatus } from '../types'
import { Body, Card } from './Card'

interface VoiceprintCardProps {
  host: HostState
  status: VoiceModeStatus
  controller: VoiceModeController
}

export function VoiceprintCard({ host, status, controller }: VoiceprintCardProps) {
  const [confirmingDeletion, setConfirmingDeletion] = useState(false)
  const running = isRunning(host)
  const progress = host.enrollment

  return (
    <Card title="Your voiceprint">
      <Body>
        Basil learns your voice from about 20 seconds of speech so it can tell you apart from other voices. Only a mathematical summary is kept, never the recording.
      </Body>
      <Body strong>{status.enrolled ? 'A voiceprint is set up.' : 'No voiceprint is set up.'}</Body>
      {host.phase === 'enrolling' ? (
        <>
          {progress ? (
            <>
              <DownloadProgress
                percent={(progress.seconds / Math.max(1, progress.targetSeconds)) * 100}
                label="Voiceprint setup"
              />
              {progress.prompt && <Body strong>Read aloud: {progress.prompt}</Body>}
            </>
          ) : (
            <Body>Connecting to the microphone…</Body>
          )}
          <div className="vm-actions">
            <button type="button" className="vm-button" onClick={controller.stop}>Cancel Voiceprint Setup</button>
          </div>
        </>
      ) : confirmingDeletion ? (
        <InlineDeleteConfirm
          label="Delete your voiceprint? Ambient listening will then respond to any voice, and spoken approvals stop working until you set up a new voiceprint."
          layout="stacked"
          ariaLabel="Delete your voiceprint"
          onCancel={() => setConfirmingDeletion(false)}
          onConfirm={() => {
            setConfirmingDeletion(false)
            controller.deleteVoiceprint()
          }}
        />
      ) : (
        <div className="vm-actions">
          <button type="button" className="vm-button vm-button--primary" disabled={running || controller.busy} onClick={controller.startEnrollment}>
            {status.enrolled ? 'Redo Voiceprint' : 'Set Up Voiceprint'}
          </button>
          {status.enrolled && (
            <button type="button" className="vm-button" disabled={running || controller.busy} onClick={() => setConfirmingDeletion(true)}>
              Delete Voiceprint
            </button>
          )}
        </div>
      )}
      {host.enrollmentResult && <Body strong>{host.enrollmentResult}</Body>}
    </Card>
  )
}
