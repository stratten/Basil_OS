import './capture-transcript.css';

interface Props {
  /** The words heard so far, already joined into one string. Empty or blank shows the idle prompt instead. */
  words: string;
  idleText?: string;
  /** Layout and size belong to the host surface; this component owns only the type treatment, so every live transcript looks alike. */
  className?: string;
}

/** The one line that shows what Basil has heard so far while a voice capture is live. */
export default function CaptureTranscript({ words, idleText = 'Listening...', className }: Props) {
  const heard = words.trim();
  const idle = heard === '';
  const classes = ['capture-transcript', idle ? 'capture-transcript--idle' : '', className ?? ''].filter(Boolean).join(' ');
  return <span className={classes}>{idle ? idleText : heard}</span>;
}
