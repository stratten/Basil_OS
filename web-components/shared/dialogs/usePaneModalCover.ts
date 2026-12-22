import { useEffect } from 'react'
import './pane-modal-cover.css'

/** Set on a modal host while a shared Basil modal covers it, so the stylesheet can blur the pane under the modal. */
export const PANE_MODAL_COVER_ATTRIBUTE = 'data-pane-modal-cover'

const COVERING_MODAL_SELECTOR = ':scope > .basil-modal-backdrop'

/**
 * Marks the modal host with `data-pane-modal-cover` while a `BasilModalDialog` drawn into it is open (see `ModalHostContext`).
 * Chromium's backdrop blur leaves some text sharp, such as field labels, so `pane-modal-cover.css` blurs the pane's own content instead and lets the scrim only dim, the way the agent task window does. Only the host's direct children are watched, so the pane is restyled once when a modal opens or closes and not on every change inside it.
 */
export function usePaneModalCover(host: HTMLElement | null): void {
  useEffect(() => {
    if (!host || typeof MutationObserver === 'undefined') return
    const sync = () => host.toggleAttribute(PANE_MODAL_COVER_ATTRIBUTE, host.querySelector(COVERING_MODAL_SELECTOR) !== null)
    const observer = new MutationObserver(sync)
    observer.observe(host, { childList: true })
    sync()
    return () => {
      observer.disconnect()
      host.removeAttribute(PANE_MODAL_COVER_ATTRIBUTE)
    }
  }, [host])
}
