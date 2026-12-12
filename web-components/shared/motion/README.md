# Choosing a motion primitive

Every surface that eases something in, out or into a new place should use one of these rather than a new local animation. Find the row that matches what changes, and use the primitive in it.

| What changes | Use | Where | Notes |
| --- | --- | --- | --- |
| Something appears or disappears and its size does not matter (overlay, toast, badge that floats) | `PresenceRegion` or `usePresenceTransition` | `shared/motion` | Fades and moves only, never the height. The consumer writes the CSS for the phases. |
| Something appears or disappears in the flow and its neighbors must slide to make or take back the room | `CollapsiblePresence` | `shared/disclosure` | Mounts closed then opens, closes then unmounts. Shows the last visible children while it closes, so a test of the closing state sees the old content. |
| A section the person opens and closes, always mounted | `CollapsibleRegion` | `shared/disclosure` | Animates the pixel height and makes the closed content `inert` and hidden from assistive technology. Put spacing on the content, never on the frame. |
| A titled disclosure, in place of a native `details` element | `DisclosureSection` | `shared/disclosure` | A real button with `aria-expanded`, a chevron, and a `CollapsibleRegion` body. The native element cannot animate its height. |
| Long text or a long list that folds to a few lines | `ExpandableClamp`, `ExpandableList`, `useExpandableHeight` | `shared/disclosure` | For a clamp to a line count, not a full close. |
| One view replaced by another, such as a changed key or a changed state | `CrossfadeStack` | `shared/motion` | Swaps content by key and keeps both on screen during the fade. |
| Rows in a list are added, removed or reordered | `useListReorderAnimation` | `shared/motion` | Every row needs `data-flip-key` and the container needs `position: relative`. A removed row is copied so it can fade out. Rows are copied in the render phase. |
| A number or short value changes in place | `TickingValue` | `shared/motion` | Replays a small tick when the value changes and does nothing on first render. |
| Text that arrives in bursts but should read steadily | `usePacedLiveText` | `shared/motion` | Releases the text at a steady pace. |
| A window or layout change that animates the width of a long, reflowing region (a transcript) and makes it stutter | `data-host-resize-region` on the region, `useHostResizeFreeze(signature)` for a layout change inside the page, `beginHostResizeForRequestedWidth(width)` where the page asks the host to resize | `shared/motion` | Holds the region's contents at their current width and fades them out, while the region's own box keeps animating with the layout around it, then lays the text out once and fades it back in when the window and any width transition have settled. The region must stack its children vertically and clip its overflow. Import `host-resize-freeze.css`. The settle watch is `watchHostWindowSettle`, shared with `useSettledExpand`. The host should animate without blocking the page, or the page cannot paint the fade. A height-only change is not worth holding for. |
| Anything that must respect the person's motion setting in script | `prefersReducedMotion()` | `shared/motion/reducedMotion.ts` | The one check. Do not write another copy of the media query. CSS uses `reduced-motion.css`. |

Two hazards apply to every height animation. A margin on a child can collapse out of the content box and be missed by the measurement, so use padding on the content, or `display: flow-root` on the body as `DisclosureSection` does. A `gap` in the parent still counts a collapsed region, so give the space as padding inside the region and cancel the parent's gap with a negative margin on the region.

A leaving item that the surface cannot keep mounted itself is the case `useDepartingProposals` in MeetingAssistant handles with its own timing, because it also has to hold the card for a confirmation. It is a documented exception and not a pattern to copy.
