import { useContext, useEffect } from 'react';
import { usePastedImageAttach } from '../../../shared/attachments/usePastedImageAttach';
import { registerPastedImagesFailedHandler, savePastedImages } from './bridge';
import { SurfaceActivityContext } from './useFilesPickedHandler';

/** Pasted images for a text box in the task window: they are saved by native and arrive as attachments through the files-picked channel, and a native failure is shown beside the box. */
export function useAgentTaskPastedImages() {
  const surfaceIsActive = useContext(SurfaceActivityContext);
  const attach = usePastedImageAttach(savePastedImages);
  const { reportError } = attach;
  useEffect(() => {
    if (!surfaceIsActive) return undefined;
    return registerPastedImagesFailedHandler(reportError);
  }, [surfaceIsActive, reportError]);
  return attach;
}
