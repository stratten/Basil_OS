// @vitest-environment jsdom

import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BasilModalDialog } from './BasilModalDialog'
import { ModalHostContext } from './ModalHostContext'
import { PANE_MODAL_COVER_ATTRIBUTE, usePaneModalCover } from './usePaneModalCover'

function Harness({ open }: { open: boolean }) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  usePaneModalCover(host)
  return (
    <div className="sidebar-neighbor">
      <div className="pane" ref={setHost}>
        <div className="pane-content">Field label</div>
        <ModalHostContext.Provider value={host}>
          {open && <BasilModalDialog title="Linked Work" onClose={() => undefined}>Body</BasilModalDialog>}
        </ModalHostContext.Provider>
      </div>
      <aside className="sidebar">Sidebar</aside>
    </div>
  )
}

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

describe('usePaneModalCover', () => {
  it('marks the pane while a modal is drawn into it and clears the mark when the modal closes', async () => {
    await act(async () => {
      root.render(<Harness open={false} />)
    })
    const pane = container.querySelector<HTMLElement>('.pane')!
    expect(pane.hasAttribute(PANE_MODAL_COVER_ATTRIBUTE)).toBe(false)

    await act(async () => {
      root.render(<Harness open />)
    })
    expect(pane.querySelector(':scope > .basil-modal-backdrop')).not.toBeNull()
    expect(pane.hasAttribute(PANE_MODAL_COVER_ATTRIBUTE)).toBe(true)
    expect(container.querySelector('.sidebar')!.closest('[data-pane-modal-cover]')).toBeNull()

    await act(async () => {
      root.render(<Harness open={false} />)
    })
    expect(pane.hasAttribute(PANE_MODAL_COVER_ATTRIBUTE)).toBe(false)
  })
})
