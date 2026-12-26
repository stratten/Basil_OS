import type { CustomAppearanceTheme } from '../../types'

interface AppearanceUpdateThemeOfferProps {
  /** The saved theme the on-screen colors started from. */
  theme: CustomAppearanceTheme
  isUpdating: boolean
  /** Nothing else may be saved or deleted while another theme request is in flight. */
  isBusy: boolean
  errorMessage: string | null
  onUpdate: () => void
  onDismiss: () => void
}

/** Shown when the colors on screen began as a saved theme and no longer match it, so the person can bring that theme up to date instead of deleting it and saving a new one. */
export function AppearanceUpdateThemeOffer({ theme, isUpdating, isBusy, errorMessage, onUpdate, onDismiss }: AppearanceUpdateThemeOfferProps) {
  return (
    <div className="appearance-update-theme-offer" role="group" aria-label={`Update the ${theme.name} theme`}>
      <p className="appearance-update-theme-message">
        These colors started from the “{theme.name}” theme and no longer match it. Update “{theme.name}” to match what you have now?
      </p>
      <div className="appearance-update-theme-actions">
        <button type="button" className="primary-button" disabled={isBusy} onClick={onUpdate}>
          {isUpdating ? 'Updating…' : `Update “${theme.name}”`}
        </button>
        <button type="button" className="secondary-button" disabled={isBusy} onClick={onDismiss}>
          Not now
        </button>
      </div>
      {errorMessage && <p className="appearance-save-theme-error" role="alert">{errorMessage}</p>}
    </div>
  )
}
