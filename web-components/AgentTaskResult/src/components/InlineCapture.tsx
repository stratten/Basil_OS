import type { CaptureStateMessage } from '../types';
import { stopFollowUpCapture, cancelFollowUpCapture, removeFollowUpCaptureReference, stopNewAgentTaskCapture, cancelNewAgentTaskCapture, stopRefinementRecording } from '../services/bridge';
import AnimatedBubble from '../../../shared/bubble/AnimatedBubble';
import EndOfSpeechRing from '../../../shared/bubble/EndOfSpeechRing';
import AttachmentDropZone from '../../../shared/attachments/AttachmentDropZone';
import CaptureTranscript from '../../../shared/capture/CaptureTranscript';
import ComposerSendButton from '../../../shared/text/ComposerSendButton';
import { useCaptureMeter } from '../store/captureMeterStore';
import { useFollowUpCaptureReferences } from '../store/followUpCaptureReferencesStore';
import FollowUpReferences from './followUp/FollowUpReferences';

interface Props {
  captureState: CaptureStateMessage;
}

// The bubble sits inside a slightly larger slot so the end-of-speech ring can wrap it, the way the header bubble is wrapped.
const BUBBLE_SIZE = 28;
const RING_SIZE = 36;

export default function InlineCapture({ captureState }: Props) {
  const audioLevel = useCaptureMeter();
  const referencePaths = useFollowUpCaptureReferences();
  if (!captureState.isCapturing) return null;

  const isFollowUp = captureState.type === 'followUp';
  const isNewAgentTask = captureState.type === 'newAgentTask';
  const isRefinement = captureState.type === 'refinement';

  const isCountingDown = captureState.silenceProgress > 0;

  const label = isFollowUp
    ? (isCountingDown ? 'Finishing follow-up...' : 'Listening for follow-up...')
    : isNewAgentTask
      ? 'Recording new task...'
      : 'Recording refinement...';

  // Only a follow-up ends on its own after a pause, so only it advertises that.
  const showsPauseHint = isFollowUp && !isCountingDown;

  const sendTitle = isFollowUp ? 'Send follow-up' : isNewAgentTask ? 'Send task' : 'Send refinement';

  const handleDone = () => {
    if (isFollowUp) stopFollowUpCapture();
    else if (isNewAgentTask) stopNewAgentTaskCapture();
    else if (isRefinement) stopRefinementRecording();
  };

  const handleCancel = () => {
    if (isFollowUp) cancelFollowUpCapture();
    else if (isNewAgentTask) cancelNewAgentTaskCapture();
    else if (isRefinement) stopRefinementRecording();
  };

  const body = (
    <>
      <div className="inline-capture-header">
        <span className="inline-capture-bubble">
          <AnimatedBubble
            size={BUBBLE_SIZE}
            mode="audioResponsive"
            baseColor="var(--recording-base, #8B0000)"
            accentColor="var(--recording-accent, #FF6347)"
            audioLevel={audioLevel}
          />
          {isCountingDown ? <EndOfSpeechRing size={RING_SIZE} secondsRemaining={captureState.silenceProgress} strokeWidth={2} /> : null}
        </span>
        <div className="inline-capture-text">
          <CaptureTranscript words={captureState.wordsDetected} className="inline-capture-transcript" />
          <div className="inline-capture-caption-row">
            <span className="inline-capture-caption">{label}</span>
            {showsPauseHint && <span className="inline-capture-hint">pause to send</span>}
          </div>
        </div>
        <div className="inline-capture-actions">
          <button type="button" className="text-followup-action-btn" onClick={handleCancel}>
            Cancel
          </button>
          <ComposerSendButton onClick={handleDone} title={sendTitle} />
        </div>
      </div>
      {isFollowUp && <FollowUpReferences paths={[...referencePaths]} onRemove={removeFollowUpCaptureReference} />}
    </>
  );

  // Native reads the dropped paths and attaches them to the recording, so the zone only supplies the highlight.
  if (isFollowUp) return <AttachmentDropZone className="inline-capture">{body}</AttachmentDropZone>;
  return <div className="inline-capture">{body}</div>;
}
