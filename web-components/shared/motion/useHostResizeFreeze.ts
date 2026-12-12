import { useLayoutEffect, useRef } from 'react';
import { beginHostResize } from './hostResizeFreeze';

/**
 * Holds the page's `data-host-resize-region` elements (see `hostResizeFreeze.ts`) whenever `signature` changes, in the same commit as the layout change it describes.
 *
 * Pass a value that changes exactly when the layout around the region changes, for example `${sidebarExpanded}|${detailTrayOpen}`. The first render never holds anything. It is a layout effect so the region is measured before the browser has advanced any transition the change starts.
 */
export function useHostResizeFreeze(signature: string): void {
  const previousSignatureRef = useRef(signature);
  useLayoutEffect(() => {
    if (previousSignatureRef.current === signature) return;
    previousSignatureRef.current = signature;
    beginHostResize();
  }, [signature]);
}
