import { useCallback, useEffect, useState } from 'react';
import { agentStore } from '../store/agentStore';
import { registerFollowUpCaptureRefusedHandler } from '../services/bridge';

/** How long the notice stays up when it is not dismissed. Long enough to read a short sentence, short enough not to outlive what it reports. */
export const FOLLOW_UP_REFUSED_NOTICE_MS = 6000;

interface Props {
  /** Whether this window is recording right now. A recording that is under way answers the notice, so it goes away. */
  capturing: boolean;
}

/**
 * Says why a follow-up recording did not start. Native refuses it when a different task window already holds the microphone, and nothing is recording then, so the recording bar has nothing to show; this notice is the only sign the person gets.
 *
 * The follow-up the window had set up to receive that recording is dropped as well. Left in place it would claim the next task that starts for any reason, filing it under the wrong conversation.
 */
export default function FollowUpCaptureRefusedNotice({ capturing }: Props) {
  // Each refusal is its own event even when the sentence is the same, so the notice time starts over for every one.
  const [refusal, setRefusal] = useState<{ text: string; id: number } | null>(null);

  useEffect(() => registerFollowUpCaptureRefusedHandler((reason) => {
    agentStore.consumePendingFollowUpParent();
    setRefusal(previous => ({ text: reason.trim() || 'A follow-up recording could not start.', id: (previous?.id ?? 0) + 1 }));
  }), []);

  useEffect(() => {
    if (capturing) setRefusal(null);
  }, [capturing]);

  useEffect(() => {
    if (refusal === null) return undefined;
    const timer = window.setTimeout(() => setRefusal(null), FOLLOW_UP_REFUSED_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [refusal]);

  const dismiss = useCallback(() => setRefusal(null), []);

  if (refusal === null) return null;
  return (
    <div className="follow-up-refused-notice" role="status" aria-live="polite">
      <span className="follow-up-refused-notice-text">{refusal.text}</span>
      <button type="button" className="follow-up-refused-notice-dismiss" onClick={dismiss} aria-label="Dismiss notice">
        Dismiss
      </button>
    </div>
  );
}
