import { useEffect, useRef, useState } from 'react'
import TokenizedSelect from '@shared/inputs/TokenizedSelect'
import {
  formatDateOnlyForDisplay,
  formatTimeOfDayForDisplay,
  formatTimestampForDisplay,
} from '@shared/format/timestampDisplay'
import { notifyDateTimeSettingsReady, onDateTimeEvent, updateDateDisplaySettings } from '../../services/dateTimeBridge'
import type { DateDisplayStyle, DateFormatKind, DateTimeSettingsFields, TimeFormatKind } from '../../types'

/** A fixed afternoon in the middle of a month, so every date order and both clock styles read differently in the option labels. */
const SAMPLE_MOMENT = new Date(2026, 8, 4, 13, 52)

const DATE_FORMAT_ORDER: readonly DateFormatKind[] = ['system', 'mdy_text', 'dmy_text', 'mdy_numeric', 'dmy_numeric', 'ymd_numeric']

function dateFormatLabel(kind: DateFormatKind): string {
  return kind === 'system' ? 'System default' : formatDateOnlyForDisplay(SAMPLE_MOMENT, { dateFormat: kind })
}

function timeFormatLabel(kind: TimeFormatKind): string {
  if (kind === 'system') return 'System default'
  const example = formatTimeOfDayForDisplay(SAMPLE_MOMENT, { timeFormat: kind })
  return kind === '12h' ? `12-hour (${example})` : `24-hour (${example})`
}

const STYLE_OPTIONS: ReadonlyArray<{ value: DateDisplayStyle; label: string }> = [
  { value: 'relative', label: 'Relative ("Today", "Yesterday", then the date)' },
  { value: 'absolute', label: 'Absolute (always the full date and time)' },
]

/** The two sample lines shown under the controls, written with the draft settings the same way every Basil window will write them. */
function previewLines(settings: DateTimeSettingsFields, now: Date): Array<{ label: string; text: string }> {
  const earlierToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 5)
  const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 14, 15, 30)
  const preferences = { style: settings.dateDisplayStyle, dateFormat: settings.dateFormat, timeFormat: settings.timeFormat }
  return [
    { label: 'This morning', text: formatTimestampForDisplay(earlierToday, preferences, now) },
    { label: 'Last month', text: formatTimestampForDisplay(lastMonth, preferences, now) },
  ]
}

export function DateTimeSection() {
  const [settings, setSettings] = useState<DateTimeSettingsFields | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [pendingRequestId, setPendingRequestId] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const pendingRequestIdRef = useRef<string | null>(null)
  const confirmedRef = useRef<DateTimeSettingsFields | null>(null)
  pendingRequestIdRef.current = pendingRequestId

  useEffect(() => {
    const unsubscribe = onDateTimeEvent((event) => {
      if (event.type === 'init' || event.type === 'snapshot') {
        const fields: DateTimeSettingsFields = {
          dateDisplayStyle: event.dateDisplayStyle,
          dateFormat: event.dateFormat,
          timeFormat: event.timeFormat,
        }
        confirmedRef.current = fields
        setSettings(fields)
        setLoadError(null)
        return
      }
      if (event.type === 'loadError') {
        setLoadError(event.message)
        return
      }
      if (event.type === 'intentResult' && event.requestId === pendingRequestIdRef.current) {
        pendingRequestIdRef.current = null
        setPendingRequestId(null)
        if (event.status === 'error') {
          setSettings(confirmedRef.current)
          setErrorMessage(event.message ?? 'Failed to save the date and time preference.')
        } else {
          setErrorMessage(null)
        }
      }
    })
    notifyDateTimeSettingsReady()
    return unsubscribe
  }, [])

  function handleChange(update: Partial<DateTimeSettingsFields>) {
    if (pendingRequestIdRef.current || !settings) return
    setErrorMessage(null)
    const requestId = updateDateDisplaySettings(update)
    pendingRequestIdRef.current = requestId
    setPendingRequestId(requestId)
    setSettings({ ...settings, ...update })
  }

  return (
    <section className="appearance-settings-section">
      <h2>Date & Time</h2>
      {loadError ? (
        <p className="appearance-settings-status" role="alert">{loadError}</p>
      ) : settings === null ? (
        <p className="appearance-settings-status" role="status">Loading date and time preferences...</p>
      ) : (
        <>
          <div className="appearance-date-time-row">
            <span className="appearance-font-label">Date Display:</span>
            <TokenizedSelect
              className="appearance-font-select"
              value={settings.dateDisplayStyle}
              disabled={pendingRequestId !== null}
              ariaLabel="Date Display"
              onValueChange={(value) => handleChange({ dateDisplayStyle: value as DateDisplayStyle })}
              options={STYLE_OPTIONS}
            />
          </div>
          <div className="appearance-date-time-row">
            <span className="appearance-font-label">Date Format:</span>
            <TokenizedSelect
              className="appearance-font-select"
              value={settings.dateFormat}
              disabled={pendingRequestId !== null}
              ariaLabel="Date Format"
              onValueChange={(value) => handleChange({ dateFormat: value as DateFormatKind })}
              options={DATE_FORMAT_ORDER.map((kind) => ({ value: kind, label: dateFormatLabel(kind) }))}
            />
          </div>
          <div className="appearance-date-time-row">
            <span className="appearance-font-label">Time Format:</span>
            <TokenizedSelect
              className="appearance-font-select"
              value={settings.timeFormat}
              disabled={pendingRequestId !== null}
              ariaLabel="Time Format"
              onValueChange={(value) => handleChange({ timeFormat: value as TimeFormatKind })}
              options={(['system', '12h', '24h'] as const).map((kind) => ({ value: kind, label: timeFormatLabel(kind) }))}
            />
          </div>
          <div className="appearance-date-time-preview" aria-label="Date and time preview">
            {previewLines(settings, new Date()).map((line) => (
              <div key={line.label} className="appearance-date-time-preview-line">
                <span className="appearance-date-time-preview-label">{line.label}</span>
                <span className="appearance-date-time-preview-value">{line.text}</span>
              </div>
            ))}
          </div>
          {errorMessage && <p className="appearance-settings-status" role="alert">{errorMessage}</p>}
        </>
      )}
    </section>
  )
}
