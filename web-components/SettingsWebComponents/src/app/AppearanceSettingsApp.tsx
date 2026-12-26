import { useEffect, useRef, useState } from 'react'
import { AppearanceColorField } from '../components/appearance/AppearanceColorField'
import { AppearanceColorPickerPopover } from '../components/appearance/AppearanceColorPickerPopover'
import { AppearancePresetSwatches } from '../components/appearance/AppearancePresetSwatches'
import { AppearanceDeleteThemeConfirm } from '../components/appearance/AppearanceDeleteThemeConfirm'
import { AppearanceSaveThemeControl } from '../components/appearance/AppearanceSaveThemeControl'
import { AppearanceUpdateThemeOffer } from '../components/appearance/AppearanceUpdateThemeOffer'
import { lookKey, looksLikeTheme, themeMatchingLook } from '../data/appearanceThemeMatch'
import { AppearancePreviewCard } from '../components/appearance/AppearancePreviewCard'
import { AppearanceTextSizeControl, nearestTextScaleStep } from '../components/appearance/AppearanceTextSizeControl'
import type { AppearancePreset } from '../data/appearancePresets'
import { AppearanceSaveBar } from '../components/appearance/AppearanceSaveBar'
import TokenizedSelect from '@shared/inputs/TokenizedSelect'
import { Switch } from '@shared/inputs/Switch'
import {
  cancelDraft,
  notifyAppearanceSettingsReady,
  onAppearanceEvent,
  previewDraft,
  resetDraft,
  saveDraft,
} from '../services/bridge'
import { DateTimeSection } from '../components/appearance/DateTimeSection'
import { applyHostTheme } from '../services/hostTheme'
import type {
  AppearanceColorFieldId,
  AppearanceSettings,
  CustomAppearanceTheme,
  CustomAppearanceThemeInput,
} from '../types'
import { useAppearanceThemes } from './useAppearanceThemes'

const DEFAULT_SETTINGS: AppearanceSettings = {
  backgroundColorRed: 0.0709251779736389,
  backgroundColorGreen: 0.10432000903519285,
  backgroundColorBlue: 0.22791699626277573,
  primaryColorRed: 0.21100852777444695,
  primaryColorGreen: 0.4699344845863317,
  primaryColorBlue: 0.8893695758678611,
  secondaryColorRed: 0.376,
  secondaryColorGreen: 0.647,
  secondaryColorBlue: 0.98,
  textColorRed: 0.9699399998499855,
  textColorGreen: 0.9902393003857255,
  textColorBlue: 1.0,
  surfaceFinish: 'metal_backdrop',
  blueprintReveal: true,
  agentTaskChainExpansion: 'single',
  textScale: 1.0,
  processingColorRed: 0.486,
  processingColorGreen: 0.227,
  processingColorBlue: 0.929,
  processingAccentColorRed: 0.867,
  processingAccentColorGreen: 0.839,
  processingAccentColorBlue: 0.996,
  preferredFont: 'Helvetica-Light',
}

function settingsEqual(a: AppearanceSettings, b: AppearanceSettings): boolean {
  return (Object.keys(a) as Array<keyof AppearanceSettings>).every((key) => a[key] === b[key])
}

function replacingColor(
  settings: AppearanceSettings,
  fieldId: AppearanceColorFieldId,
  red: number,
  green: number,
  blue: number,
): AppearanceSettings {
  switch (fieldId) {
    case 'background':
      return { ...settings, backgroundColorRed: red, backgroundColorGreen: green, backgroundColorBlue: blue }
    case 'primary':
      return { ...settings, primaryColorRed: red, primaryColorGreen: green, primaryColorBlue: blue }
    case 'secondary':
      return { ...settings, secondaryColorRed: red, secondaryColorGreen: green, secondaryColorBlue: blue }
    case 'text':
      return { ...settings, textColorRed: red, textColorGreen: green, textColorBlue: blue }
  }
}

function applyingPreset(settings: AppearanceSettings, preset: AppearancePreset): AppearanceSettings {
  return {
    ...settings,
    backgroundColorRed: preset.background.red,
    backgroundColorGreen: preset.background.green,
    backgroundColorBlue: preset.background.blue,
    primaryColorRed: preset.primary.red,
    primaryColorGreen: preset.primary.green,
    primaryColorBlue: preset.primary.blue,
    secondaryColorRed: preset.secondary.red,
    secondaryColorGreen: preset.secondary.green,
    secondaryColorBlue: preset.secondary.blue,
    textColorRed: preset.text.red,
    textColorGreen: preset.text.green,
    textColorBlue: preset.text.blue,
  }
}

function applyingCustomTheme(settings: AppearanceSettings, theme: CustomAppearanceTheme): AppearanceSettings {
  return {
    ...settings,
    backgroundColorRed: theme.backgroundColorRed,
    backgroundColorGreen: theme.backgroundColorGreen,
    backgroundColorBlue: theme.backgroundColorBlue,
    primaryColorRed: theme.primaryColorRed,
    primaryColorGreen: theme.primaryColorGreen,
    primaryColorBlue: theme.primaryColorBlue,
    secondaryColorRed: theme.secondaryColorRed,
    secondaryColorGreen: theme.secondaryColorGreen,
    secondaryColorBlue: theme.secondaryColorBlue,
    textColorRed: theme.textColorRed,
    textColorGreen: theme.textColorGreen,
    textColorBlue: theme.textColorBlue,
    surfaceFinish: theme.surfaceFinish,
  }
}

function customThemeInput(name: string, settings: AppearanceSettings): CustomAppearanceThemeInput {
  return {
    name,
    backgroundColorRed: settings.backgroundColorRed,
    backgroundColorGreen: settings.backgroundColorGreen,
    backgroundColorBlue: settings.backgroundColorBlue,
    primaryColorRed: settings.primaryColorRed,
    primaryColorGreen: settings.primaryColorGreen,
    primaryColorBlue: settings.primaryColorBlue,
    secondaryColorRed: settings.secondaryColorRed,
    secondaryColorGreen: settings.secondaryColorGreen,
    secondaryColorBlue: settings.secondaryColorBlue,
    textColorRed: settings.textColorRed,
    textColorGreen: settings.textColorGreen,
    textColorBlue: settings.textColorBlue,
    surfaceFinish: settings.surfaceFinish,
  }
}

type PendingOperation = 'save' | 'cancel' | null

export function AppearanceSettingsApp() {
  const [persisted, setPersisted] = useState<AppearanceSettings | null>(null)
  const [draft, setDraft] = useState<AppearanceSettings | null>(null)
  const [availableFonts, setAvailableFonts] = useState<readonly string[]>([])
  const [pendingOperation, setPendingOperation] = useState<PendingOperation>(null)
  const [pendingRequestId, setPendingRequestId] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [pendingExternalSnapshot, setPendingExternalSnapshot] = useState<AppearanceSettings | null>(null)
  const persistedRef = useRef<AppearanceSettings | null>(persisted)
  const pendingRequestIdRef = useRef(pendingRequestId)
  const appearanceThemes = useAppearanceThemes()
  const [themePendingDeletion, setThemePendingDeletion] = useState<CustomAppearanceTheme | null>(null)
  // The saved theme the colors on screen started from: the one just chosen, or the one the saved colors still match exactly when the page opens.
  const [baseThemeId, setBaseThemeId] = useState<string | null>(null)
  // The colors for which the person already said "Not now" to updating that theme. A further change to the colors asks again.
  const [dismissedLookKey, setDismissedLookKey] = useState<string | null>(null)
  const baseThemeResolvedRef = useRef(false)
  const [activeColorField, setActiveColorField] = useState<AppearanceColorFieldId | null>(null)
  const colorPickerAnchorRef = useRef<HTMLElement | null>(null)

  function openWebColorPicker(fieldId: AppearanceColorFieldId, anchorEl: HTMLButtonElement) {
    colorPickerAnchorRef.current = anchorEl
    setActiveColorField((current) => (current === fieldId ? null : fieldId))
  }

  useEffect(() => {
    if (baseThemeResolvedRef.current || !persisted || !appearanceThemes.hasLoaded) return
    baseThemeResolvedRef.current = true
    setBaseThemeId(themeMatchingLook(persisted, appearanceThemes.themes)?.id ?? null)
  }, [persisted, appearanceThemes.hasLoaded, appearanceThemes.themes])

  // A deleted theme is no longer something to update.
  useEffect(() => {
    if (baseThemeId !== null && appearanceThemes.hasLoaded && !appearanceThemes.themes.some((theme) => theme.id === baseThemeId)) {
      setBaseThemeId(null)
    }
  }, [baseThemeId, appearanceThemes.hasLoaded, appearanceThemes.themes])

  persistedRef.current = persisted
  pendingRequestIdRef.current = pendingRequestId

  const baseTheme = baseThemeId === null ? null : appearanceThemes.themes.find((theme) => theme.id === baseThemeId) ?? null
  const hasUnsavedChanges = draft !== null && persisted !== null && !settingsEqual(draft, persisted)

  useEffect(() => {
    const unsubscribe = onAppearanceEvent((event) => {
      if (event.type === 'themeChanged') {
        applyHostTheme(event.theme, event.fonts)
        return
      }
      if (event.type === 'draftTextScale') {
        // A text size keyboard shortcut already applied this size natively, so the draft only needs to follow it; previewing it again would be redundant.
        setDraft((currentDraft) => (currentDraft ? { ...currentDraft, textScale: nearestTextScaleStep(event.textScale) } : currentDraft))
        return
      }
      if (event.type === 'colorPicked') {
        setDraft((currentDraft) => {
          if (!currentDraft) return currentDraft
          const nextDraft = replacingColor(currentDraft, event.fieldId, event.red, event.green, event.blue)
          previewDraft(nextDraft)
          return nextDraft
        })
        return
      }
      if (event.type === 'init' || event.type === 'snapshot') {
        if (event.type === 'init') {
          applyHostTheme(event.theme, event.fonts)
        }
        setAvailableFonts(event.availableFonts)
        setPersisted(event.settings)
        setDraft((currentDraft) => {
          const isClean = currentDraft === null
            || persistedRef.current === null
            || settingsEqual(currentDraft, persistedRef.current)
            || settingsEqual(currentDraft, event.settings)
          if (isClean) {
            setPendingExternalSnapshot(null)
            return event.settings
          }
          setPendingExternalSnapshot(event.settings)
          return currentDraft
        })
        return
      }
      if (event.type === 'intentResult') {
        if (event.requestId !== pendingRequestIdRef.current) {
          return
        }
        setPendingOperation(null)
        setPendingRequestId(null)
        if (event.status === 'error') {
          setErrorMessage(event.message ?? 'The request could not be completed.')
        } else {
          setErrorMessage(null)
        }
      }
    })
    notifyAppearanceSettingsReady()
    return unsubscribe
  }, [])

  function updateDraft(next: AppearanceSettings) {
    if (!draft || !persisted) return
    setDraft(next)
    previewDraft(next)
  }

  function handleSave() {
    if (!draft || pendingOperation) return
    setPendingOperation('save')
    setErrorMessage(null)
    const requestId = saveDraft(draft)
    pendingRequestIdRef.current = requestId
    setPendingRequestId(requestId)
  }

  function handleCancel() {
    if (!persisted || pendingOperation) return
    setPendingOperation('cancel')
    setErrorMessage(null)
    const requestId = cancelDraft()
    pendingRequestIdRef.current = requestId
    setPendingRequestId(requestId)
    setDraft(persisted)
  }

  function handleReset() {
    if (!draft || !persisted) return
    setBaseThemeId(null)
    updateDraft(DEFAULT_SETTINGS)
    resetDraft()
  }

  function handleReloadExternalSnapshot() {
    if (!pendingExternalSnapshot) return
    setDraft(pendingExternalSnapshot)
    setPersisted(pendingExternalSnapshot)
    setPendingExternalSnapshot(null)
  }

  if (!draft || !persisted) {
    return (
      <div className="appearance-settings-shell">
        <p className="appearance-settings-status" role="status">Loading appearance settings...</p>
        <DateTimeSection />
      </div>
    )
  }

  return (
    <div className="appearance-settings-shell">
      {pendingExternalSnapshot && (
        <div className="appearance-external-change-banner" role="status">
          <span>Settings changed elsewhere.</span>
          <button type="button" className="secondary-button" onClick={handleReloadExternalSnapshot}>Reload</button>
        </div>
      )}

      <DateTimeSection />

      <section className="appearance-settings-section">
        <h2>Color Theme</h2>
        <AppearancePresetSwatches
          onSelect={(preset) => {
            setBaseThemeId(null)
            updateDraft(applyingPreset(draft, preset))
          }}
          customThemes={appearanceThemes.themes}
          onSelectCustom={(theme) => {
            setBaseThemeId(theme.id)
            updateDraft(applyingCustomTheme(draft, theme))
          }}
          onRequestDeleteCustom={(theme) => {
            appearanceThemes.clearError()
            setThemePendingDeletion(theme)
          }}
          deleteDisabled={appearanceThemes.pendingOperation !== null}
        />
        {appearanceThemes.loadError && (
          <p className="appearance-settings-status" role="alert">{appearanceThemes.loadError}</p>
        )}
        {themePendingDeletion && (
          <AppearanceDeleteThemeConfirm
            theme={themePendingDeletion}
            isDeleting={appearanceThemes.pendingOperation === 'delete'}
            errorMessage={appearanceThemes.errorOperation === 'delete' ? appearanceThemes.errorMessage : null}
            onConfirm={() => appearanceThemes.deleteTheme(themePendingDeletion.id, () => setThemePendingDeletion(null))}
            onCancel={() => {
              appearanceThemes.clearError()
              setThemePendingDeletion(null)
            }}
          />
        )}
        <div className="appearance-finish-toggle" role="group" aria-label="Surface finish">
          <span className="appearance-finish-label">Finish:</span>
          <button
            type="button"
            className={`appearance-finish-option${draft.surfaceFinish === 'flat' ? ' is-selected' : ''}`}
            aria-pressed={draft.surfaceFinish === 'flat'}
            onClick={() => updateDraft({ ...draft, surfaceFinish: 'flat' })}
          >
            Flat
          </button>
          <button
            type="button"
            className={`appearance-finish-option${draft.surfaceFinish === 'metal' ? ' is-selected' : ''}`}
            aria-pressed={draft.surfaceFinish === 'metal'}
            onClick={() => updateDraft({ ...draft, surfaceFinish: 'metal' })}
          >
            Metallic
          </button>
          <button
            type="button"
            className={`appearance-finish-option${draft.surfaceFinish === 'metal_backdrop' ? ' is-selected' : ''}`}
            aria-pressed={draft.surfaceFinish === 'metal_backdrop'}
            title="Brushed-metal sheen on window backgrounds only; messages, cards, and inputs stay solid. Windows not yet updated show standard Metallic."
            onClick={() => updateDraft({ ...draft, surfaceFinish: 'metal_backdrop' })}
          >
            Metallic (background only)
          </button>
        </div>
        <div className="appearance-blueprint-reveal">
          <Switch
            id="appearance-blueprint-reveal"
            label="Draw a blueprint as windows appear"
            checked={draft.blueprintReveal}
            onChange={(blueprintReveal) => updateDraft({ ...draft, blueprintReveal })}
          />
          <p className="appearance-blueprint-reveal-hint">A green blueprint of the layout draws in for about a second, then the real window fades in over it. The Dill quick answer widget supports it today, and it applies the next time the widget opens. It is skipped when macOS Reduce Motion is on.</p>
        </div>
        <div className="appearance-color-columns">
          <div className="appearance-color-column">
            <AppearanceColorField
              id="appearance-background-color"
              label="Background Color:"
              fieldId="background"
              red={draft.backgroundColorRed}
              green={draft.backgroundColorGreen}
              blue={draft.backgroundColorBlue}
              onRequestPicker={(req, anchor) => openWebColorPicker(req.fieldId, anchor)}
            />
            <AppearanceColorField
              id="appearance-text-color"
              label="Text Color:"
              fieldId="text"
              red={draft.textColorRed}
              green={draft.textColorGreen}
              blue={draft.textColorBlue}
              onRequestPicker={(req, anchor) => openWebColorPicker(req.fieldId, anchor)}
            />
          </div>
          <div className="appearance-color-column">
            <AppearanceColorField
              id="appearance-primary-color"
              label="Primary Color:"
              fieldId="primary"
              red={draft.primaryColorRed}
              green={draft.primaryColorGreen}
              blue={draft.primaryColorBlue}
              onRequestPicker={(req, anchor) => openWebColorPicker(req.fieldId, anchor)}
            />
            <AppearanceColorField
              id="appearance-secondary-color"
              label="Secondary Color:"
              fieldId="secondary"
              red={draft.secondaryColorRed}
              green={draft.secondaryColorGreen}
              blue={draft.secondaryColorBlue}
              onRequestPicker={(req, anchor) => openWebColorPicker(req.fieldId, anchor)}
            />
          </div>
        </div>
        {activeColorField && (
          <AppearanceColorPickerPopover
            isOpen
            anchorRef={colorPickerAnchorRef}
            title={
              activeColorField === 'background'
                ? 'Background Color'
                : activeColorField === 'primary'
                  ? 'Primary Color'
                  : activeColorField === 'secondary'
                    ? 'Secondary Color'
                    : 'Text Color'
            }
            red={
              activeColorField === 'background'
                ? draft.backgroundColorRed
                : activeColorField === 'primary'
                  ? draft.primaryColorRed
                  : activeColorField === 'secondary'
                    ? draft.secondaryColorRed
                    : draft.textColorRed
            }
            green={
              activeColorField === 'background'
                ? draft.backgroundColorGreen
                : activeColorField === 'primary'
                  ? draft.primaryColorGreen
                  : activeColorField === 'secondary'
                    ? draft.secondaryColorGreen
                    : draft.textColorGreen
            }
            blue={
              activeColorField === 'background'
                ? draft.backgroundColorBlue
                : activeColorField === 'primary'
                  ? draft.primaryColorBlue
                  : activeColorField === 'secondary'
                    ? draft.secondaryColorBlue
                    : draft.textColorBlue
            }
            onChange={({ red, green, blue }) =>
              updateDraft(replacingColor(draft, activeColorField, red, green, blue))
            }
            onClose={() => setActiveColorField(null)}
          />
        )}
        <AppearanceSaveThemeControl
          customThemes={appearanceThemes.themes}
          isSaving={appearanceThemes.pendingOperation === 'save'}
          isBusy={appearanceThemes.pendingOperation !== null}
          errorMessage={appearanceThemes.errorOperation === 'save' ? appearanceThemes.errorMessage : null}
          onSave={(name, onSaved) => appearanceThemes.saveTheme(customThemeInput(name, draft), onSaved)}
          onDismissError={appearanceThemes.clearError}
        />
      </section>

      <section className="appearance-settings-section">
        <h2>Typography</h2>
        <label className="appearance-font-label">Preferred Font:</label>
        <TokenizedSelect
          className="appearance-font-select"
          value={draft.preferredFont}
          ariaLabel="Preferred Font"
          onValueChange={(preferredFont) => updateDraft({ ...draft, preferredFont })}
          options={[
            ...(!availableFonts.includes(draft.preferredFont) ? [{ value: draft.preferredFont, label: draft.preferredFont }] : []),
            ...availableFonts.map((font) => ({ value: font, label: font })),
          ]}
        />
        <AppearanceTextSizeControl
          value={draft.textScale}
          onChange={(textScale) => updateDraft({ ...draft, textScale })}
        />
      </section>

      <section className="appearance-settings-section">
        <h2>Preview</h2>
        <AppearancePreviewCard draft={draft} />
      </section>

      <section className="appearance-settings-section">
        {baseTheme && !looksLikeTheme(draft, baseTheme) && dismissedLookKey !== lookKey(draft) && (
          <AppearanceUpdateThemeOffer
            theme={baseTheme}
            isUpdating={appearanceThemes.pendingOperation === 'update'}
            isBusy={appearanceThemes.pendingOperation !== null}
            errorMessage={appearanceThemes.errorOperation === 'update' ? appearanceThemes.errorMessage : null}
            onUpdate={() => appearanceThemes.updateTheme(baseTheme.id, customThemeInput(baseTheme.name, draft), () => undefined)}
            onDismiss={() => {
              appearanceThemes.clearError()
              setDismissedLookKey(lookKey(draft))
            }}
          />
        )}
        <AppearanceSaveBar
          hasUnsavedChanges={hasUnsavedChanges}
          isSaving={pendingOperation === 'save'}
          isCanceling={pendingOperation === 'cancel'}
          errorMessage={errorMessage}
          onSave={handleSave}
          onCancel={handleCancel}
          onReset={handleReset}
        />
      </section>
    </div>
  )
}
