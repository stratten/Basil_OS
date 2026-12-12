import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { WindowControlButton } from '@shared/windowChrome/WindowControlButton'

interface Props {
  src: string
  alt: string
  caption?: string
  onClose: () => void
}

const WINDOW_SURFACE_SELECTOR = '.basil-webkit-window-surface'

/** Shows one setup reference image at the largest size the window allows. Escape, the close button, or a click on the dark backdrop closes it, and focus returns to whatever opened it. The backdrop is drawn inside the window surface when there is one, so it takes the window's rounded clip instead of covering the transparent area around it. */
export function SetupImageLightbox({ src, alt, caption, onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const [portalTarget] = useState<HTMLElement>(() => document.querySelector<HTMLElement>(WINDOW_SURFACE_SELECTOR) ?? document.body)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null
    dialogRef.current?.focus()
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onCloseRef.current()
      }
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
      previouslyFocused?.focus?.()
    }
  }, [])

  return createPortal(
    <div
      className="setup-image-lightbox-backdrop"
      data-testid="setup-image-lightbox"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="setup-image-lightbox"
        role="dialog"
        aria-modal="true"
        aria-label={alt}
        tabIndex={-1}
      >
        <WindowControlButton kind="close" label="Close image" className="setup-image-lightbox-close" onClick={onClose} />
        <img className="setup-image-lightbox-image" src={src} alt={alt} />
        {caption ? <p className="setup-image-lightbox-caption">{caption}</p> : null}
      </div>
    </div>,
    portalTarget,
  )
}
