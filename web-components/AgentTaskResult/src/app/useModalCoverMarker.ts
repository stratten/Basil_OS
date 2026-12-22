import { useEffect } from 'react';

/** Set on the modal host while a modal covers it, so the stylesheet can blur the pane under the modal. */
export const MODAL_COVER_ATTRIBUTE = 'data-modal-cover';

/** The modals drawn over the pane. Each one mounts as a direct child of the modal host, or inside one of the presence regions that are. */
const COVERING_MODAL_SELECTOR = [
  ':scope > .checklist-window-region:not([hidden]) > .overlay-backdrop',
  ':scope > .approval-presence-region:not([data-presence-phase="exiting"]) .overlay-backdrop:not(.overlay-backdrop--docked):not([hidden])',
  ':scope > .checkpoint-presence-region--overlay:not([data-presence-phase="exiting"])',
  ':scope > .basil-modal-backdrop',
].join(', ');

/** The direct children of the modal host whose contents decide whether a modal is showing. */
const MODAL_REGION_SELECTOR = ':scope > .checklist-window-region, :scope > .approval-presence-region, :scope > .checkpoint-presence-region';

export function modalCoversHost(host: Element): boolean {
  return host.querySelector(COVERING_MODAL_SELECTOR) !== null;
}

/**
 * Marks the modal host with `data-modal-cover` while a modal covers it. A `:has()` rule on the host would say the same thing, but Chromium then restyles everything in the pane on every frame that anything in it moves, which on a long thread stalls each expanding and collapsing animation. Here only the modal regions are watched, so the pane is restyled once when a modal opens or closes.
 */
export function useModalCoverMarker(host: HTMLElement | null): void {
  useEffect(() => {
    if (!host || typeof MutationObserver === 'undefined') return;
    const sync = () => host.toggleAttribute(MODAL_COVER_ATTRIBUTE, modalCoversHost(host));
    const regionObserver = new MutationObserver(sync);
    const observeRegions = () => {
      regionObserver.disconnect();
      host.querySelectorAll(MODAL_REGION_SELECTOR).forEach(region => {
        regionObserver.observe(region, { attributes: true, attributeFilter: ['hidden', 'class', 'data-presence-phase'], childList: true, subtree: true });
      });
    };
    const hostObserver = new MutationObserver(() => {
      observeRegions();
      sync();
    });
    hostObserver.observe(host, { childList: true });
    observeRegions();
    sync();
    return () => {
      hostObserver.disconnect();
      regionObserver.disconnect();
      host.removeAttribute(MODAL_COVER_ATTRIBUTE);
    };
  }, [host]);
}
