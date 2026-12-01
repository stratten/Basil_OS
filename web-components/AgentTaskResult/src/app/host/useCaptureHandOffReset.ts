import { useEffect, type Dispatch, type SetStateAction } from 'react';
import type { CaptureStateMessage } from '../../types';

/**
 * The host marks the message that ends a recording as submitted so the header can show a hand-off while the new turn is being registered. That flag has to end with the hand-off, or it would show the ring again once the task finishes. It is cleared when the displayed task is running, which is the ordinary processing bubble taking over, and when the window moves to another task, so a turn that never registers cannot leave a ring behind.
 */
export function useCaptureHandOffReset(
  captureState: CaptureStateMessage | null,
  setCaptureState: Dispatch<SetStateAction<CaptureStateMessage | null>>,
  isProcessing: boolean,
  displayedTaskId: string | undefined,
): void {
  const submittedHandOff = captureState?.submitted === true;
  useEffect(() => {
    if (submittedHandOff && isProcessing) setCaptureState(null);
  }, [submittedHandOff, isProcessing, setCaptureState]);
  useEffect(() => {
    setCaptureState(current => (current?.submitted ? null : current));
  }, [displayedTaskId, setCaptureState]);
}
