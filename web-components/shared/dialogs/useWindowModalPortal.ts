import { useContext, useEffect, useState } from 'react'
import { ModalHostContext } from './ModalHostContext'
import './basil-modal-dialog.css'

const WINDOW_SURFACE_SELECTOR = '.basil-webkit-window-surface'

export interface WindowModalPortal {
  /** Where to portal the modal, or null until the window surface has been mounted. */
  target: HTMLElement | null
  /** The canonical Basil modal backdrop class for that target. */
  backdropClassName: string
}

/**
 * Where a modal that is rendered inside a panel should be drawn so it looks like every other Basil modal.
 * A `position: fixed` overlay covers the whole page, including the transparent corners outside a Basil window's rounded clip, so a modal is portaled into the window surface and given the canonical backdrop instead, which takes the surface's rounded clip and leaves the title bar clear. Anywhere without a window surface it falls back to the document body with the viewport backdrop.
 * The target is read after mount, because the surface belongs to an ancestor that is not in the document during this component's first render.
 */
export function useWindowModalPortal(): WindowModalPortal {
  const modalHost = useContext(ModalHostContext)
  const [target, setTarget] = useState<HTMLElement | null>(null)
  useEffect(() => {
    setTarget(modalHost ?? document.querySelector<HTMLElement>(WINDOW_SURFACE_SELECTOR) ?? document.body)
  }, [modalHost])
  const onBody = target === document.body
  return { target, backdropClassName: onBody ? 'basil-modal-backdrop basil-modal-backdrop--viewport' : 'basil-modal-backdrop' }
}
