import { useState } from 'react'
import { InlineDeleteConfirm } from '@shared/dialogs/InlineDeleteConfirm'
import { Switch } from '@shared/inputs/Switch'
import { describeRecord } from '../app/voiceModeText'
import type { VoiceModeController } from '../app/useVoiceMode'
import type { VoiceModeStatus } from '../types'
import { Body, Card } from './Card'

interface LogCardProps {
  status: VoiceModeStatus
  controller: VoiceModeController
}

export function LogCard({ status, controller }: LogCardProps) {
  const [confirmingDeletion, setConfirmingDeletion] = useState(false)
  const records = controller.shadowRecords

  return (
    <Card title="Listening log">
      <Body>
        Basil can keep a log of what it heard and decided while listening, for 7 days, so you can check how well it tells speech meant for it from everything else. The log stays on this Mac.
      </Body>
      <Switch
        id="vm-shadow-mode"
        label="Keep a local listening log"
        checked={status.settings.shadow_mode}
        disabled={controller.busy}
        onChange={(checked) => controller.update({ shadow_mode: checked })}
      />
      {confirmingDeletion ? (
        <InlineDeleteConfirm
          label="Delete the listening log? Every entry is removed from this Mac."
          layout="stacked"
          ariaLabel="Delete the listening log"
          onCancel={() => setConfirmingDeletion(false)}
          onConfirm={() => {
            setConfirmingDeletion(false)
            controller.deleteShadowLog()
          }}
        />
      ) : (
        <div className="vm-actions">
          <button type="button" className="vm-button" disabled={controller.busy} onClick={controller.loadShadowLog}>Show Recent Entries</button>
          <button type="button" className="vm-button" disabled={controller.busy} onClick={() => setConfirmingDeletion(true)}>Delete Log</button>
        </div>
      )}
      {records !== null && (records.length === 0 ? (
        <Body strong>The log is empty.</Body>
      ) : (
        <ul className="vm-log" aria-label="Recent listening log entries">
          {records.map((record, index) => (
            <li key={`${record.ts}-${index}`} className="vm-log-entry">{describeRecord(record)}</li>
          ))}
        </ul>
      ))}
    </Card>
  )
}
