// @vitest-environment jsdom

import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { BasilModalDialog } from './BasilModalDialog'
import { PaneModalHost } from './PaneModalHost'
import { PANE_MODAL_COVER_ATTRIBUTE } from './usePaneModalCover'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function OpenButtonWithModal() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open</button>
      {open && <BasilModalDialog title="Linked Work" onClose={() => setOpen(false)}>Body</BasilModalDialog>}
    </>
  )
}

describe('PaneModalHost', () => {
  it('draws a modal opened inside it into the host only, blurs the host content, and leaves a sibling alone', async () => {
    await act(async () => {
      root.render(
        <div className="window">
          <aside className="sidebar">Sidebar</aside>
          <PaneModalHost className="pane">
            <div className="scrolling-pane"><OpenButtonWithModal /></div>
          </PaneModalHost>
        </div>,
      )
    })
    const host = container.querySelector<HTMLElement>('.pane')!
    expect(host).toHaveProperty('className', 'basil-pane-modal-host pane')
    expect(host.hasAttribute(PANE_MODAL_COVER_ATTRIBUTE)).toBe(false)

    await act(async () => {
      container.querySelector<HTMLButtonElement>('.scrolling-pane button')!.click()
    })
    expect(host.querySelector(':scope > .basil-modal-backdrop')).not.toBeNull()
    expect(document.querySelectorAll('.basil-modal-backdrop')).toHaveLength(1)
    expect(host.hasAttribute(PANE_MODAL_COVER_ATTRIBUTE)).toBe(true)
    expect(container.querySelector('.sidebar')!.closest(`[${PANE_MODAL_COVER_ATTRIBUTE}]`)).toBeNull()

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(host.querySelector('.basil-modal-backdrop')).toBeNull()
    expect(host.hasAttribute(PANE_MODAL_COVER_ATTRIBUTE)).toBe(false)
  })
})
