import { createContext } from 'react'

/**
 * The pane a modal should be drawn inside, so its dimmed, blurred backdrop covers that pane and nothing else.
 *
 * A window that has a sidebar or a side panel beside its main pane provides its main pane here (as a state value set from a ref callback, so it is `null` only until the pane has mounted). Every shared modal then portals into that pane, takes its rounded clip, and leaves the neighbors usable, the same as the agent task "input needed" dialog. With no provider, a modal falls back to the Basil window surface and then the document body, as before. The pane must be positioned (`position: relative`), because the backdrop is absolutely positioned inside it.
 */
export const ModalHostContext = createContext<HTMLElement | null>(null)
