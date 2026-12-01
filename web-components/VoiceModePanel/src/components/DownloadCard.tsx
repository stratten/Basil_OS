import { useState } from 'react'
import { InlineDeleteConfirm } from '@shared/dialogs/InlineDeleteConfirm'
import { DownloadProgress } from '@shared/status/DownloadProgress'
import { DOWNLOAD_SIZE_DESCRIPTION } from '../app/voiceModeText'
import type { VoiceModeController } from '../app/useVoiceMode'
import type { VoiceModeStatus } from '../types'
import { Body, Card } from './Card'

interface DownloadCardProps {
  status: VoiceModeStatus
  controller: VoiceModeController
  running: boolean
}

export function DownloadCard({ status, controller, running }: DownloadCardProps) {
  const [confirmingRemoval, setConfirmingRemoval] = useState(false)
  const { pack } = status

  if (pack.state === 'installed') {
    return (
      <Card title="Download">
        <Body>Installed.</Body>
        {confirmingRemoval ? (
          <InlineDeleteConfirm
            label="Remove the Voice Mode download? The speech voices and the speaker model are deleted from this Mac. You can download them again later."
            confirmLabel="Remove"
            layout="stacked"
            ariaLabel="Remove the Voice Mode download"
            onCancel={() => setConfirmingRemoval(false)}
            onConfirm={() => {
              setConfirmingRemoval(false)
              controller.removePack()
            }}
          />
        ) : (
          <div className="vm-actions">
            <button type="button" className="vm-button" disabled={running || controller.busy} onClick={() => setConfirmingRemoval(true)}>
              Remove Download
            </button>
          </div>
        )}
      </Card>
    )
  }

  if (pack.state === 'installing') {
    return (
      <Card title="Download">
        <DownloadProgress
          percent={pack.progress * 100}
          downloadedBytes={pack.bytes_done}
          totalBytes={pack.bytes_total}
          label="Voice Mode download"
        />
      </Card>
    )
  }

  return (
    <Card title="Download">
      <Body>
        Voice Mode is optional. It needs a one-time download of {DOWNLOAD_SIZE_DESCRIPTION} (speech voices and a speaker model). Nothing is downloaded until you choose to.
      </Body>
      {pack.state === 'failed' && pack.error && <Body strong>The last download failed: {pack.error}</Body>}
      <div className="vm-actions">
        <button type="button" className="vm-button vm-button--primary" disabled={controller.busy} onClick={controller.installPack}>
          Download Voice Mode
        </button>
      </div>
    </Card>
  )
}
