import AnimatedBubble, { type BubbleMode } from '@shared/bubble/AnimatedBubble'
import { headline, phaseDetail } from '../../app/voiceModeText'
import { useVoiceMeter } from '../../app/voiceMeterStore'
import type { FeedPhase, HostState, VoiceModeStatus } from '../../types'

const ORB_SIZE = 64

interface PhaseOrbProps {
  host: HostState
  status: VoiceModeStatus | null
  phase: FeedPhase
}

/** The orb moves with the person's voice while Basil hears them, shows it is busy while Basil works something out or speaks, and rests otherwise. It is also busy while the session starts, reconnects or enrolls. */
export function bubbleModeFor(host: HostState, phase: FeedPhase): BubbleMode {
  if (host.phase === 'starting' || host.phase === 'reconnecting' || host.phase === 'enrolling') return 'processing'
  if (host.phase !== 'listening') return 'ambient'
  if (phase === 'hearing') return 'audioResponsive'
  if (phase === 'transcribing' || phase === 'checking' || phase === 'thinking' || phase === 'working' || phase === 'speaking') return 'processing'
  return 'ambient'
}

/** The orb's colors are the app's state colors, the same ones the capture bubble uses (AgentTaskCaptureInput deriveBubbleColors): red while the person's voice is being captured, the processing purple while Basil takes something in, works or speaks, and green when it is ready and waiting. A failed session is the error red and a session that is off or suspended is neutral, so neither looks ready. They are never the brand blue, which means nothing here. */
export function bubbleColorsFor(mode: BubbleMode, host: HostState): { baseColor: string; accentColor: string } {
  if (host.phase === 'failed') return { baseColor: 'var(--error-base)', accentColor: 'var(--recording-accent)' }
  if (host.phase === 'off' || host.phase === 'suspended') return { baseColor: 'var(--text-secondary)', accentColor: 'var(--separator-color)' }
  if (mode === 'audioResponsive') return { baseColor: 'var(--recording-base)', accentColor: 'var(--recording-accent)' }
  if (mode === 'processing') return { baseColor: 'var(--processing-base)', accentColor: 'var(--processing-accent)' }
  return { baseColor: 'var(--ready-base)', accentColor: 'var(--ready-accent)' }
}

/** The only leaf that reads the microphone level, so a level tick re-renders the orb and nothing else. */
function OrbBubble({ mode, host }: { mode: BubbleMode; host: HostState }) {
  const level = useVoiceMeter()
  // The status pill beside the orb already says what Basil is doing, so the orb carries no tooltip of its own.
  return <AnimatedBubble size={ORB_SIZE} mode={mode} title="" {...bubbleColorsFor(mode, host)} audioLevel={mode === 'audioResponsive' ? level : 0} />
}

function pillClass(host: HostState, phase: FeedPhase): string {
  if (host.phase === 'off') return 'vm-pill vm-pill--off'
  if (host.phase === 'failed' || (host.phase === 'listening' && phase === 'error')) return 'vm-pill vm-pill--failed'
  return 'vm-pill'
}

export function PhaseOrb({ host, status, phase }: PhaseOrbProps) {
  const detail = phaseDetail(host)
  return (
    <header className="vm-header">
      <div className="vm-orb" aria-hidden="true" style={{ width: ORB_SIZE, height: ORB_SIZE }}>
        <OrbBubble mode={bubbleModeFor(host, phase)} host={host} />
      </div>
      <div className="vm-header-text">
        <p className={pillClass(host, phase)} role="status">{headline(host, status, phase)}</p>
        {detail && <p className="vm-body">{detail}</p>}
      </div>
    </header>
  )
}
