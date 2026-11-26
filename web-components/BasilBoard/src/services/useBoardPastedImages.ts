import { useEffect } from 'react';
import { usePastedImageAttach } from '../../../shared/attachments/usePastedImageAttach';
import { registerPastedImagesFailedHandler, savePastedImages, type PastedImageTarget } from './bridge';

/** Pasted images for a Board text box: native saves them and returns them through the box's picked-files callback as attachments, and a native failure is shown beside the box. */
export function useBoardPastedImages(target: PastedImageTarget) {
  const attach = usePastedImageAttach((dataUrls) => savePastedImages(target, dataUrls));
  const { reportError } = attach;
  useEffect(() => registerPastedImagesFailedHandler(target, reportError), [target, reportError]);
  return attach;
}
