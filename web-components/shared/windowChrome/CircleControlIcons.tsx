/** The outline stop, pause, and play icons that the Notetaker uses for recording controls and that Agent Task windows use for running-task controls. One definition, so the two surfaces always match: 16px viewBox, `currentColor`, thin strokes. Sizing comes from the button class that hosts the icon. `MeetingAssistant/src/components/MeetingIcons.tsx` re-exports these under the same names. */

export function StopCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><rect x="5.5" y="5.5" width="5" height="5" rx=".5" fill="currentColor" stroke="none" /></svg>;
}

export function PlayCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="m6.5 5.3 4.3 2.7-4.3 2.7V5.3Z" fill="currentColor" stroke="none" /></svg>;
}

export function PauseCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="M6.6 5.6v4.8M9.4 5.6v4.8" strokeLinecap="round" /></svg>;
}

/** The check circle for deciding yes on an approval or a question. It deliberately differs from the stop circle, because Stop ends the whole task and Deny only refuses one request. */
export function ApproveCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="m5.4 8.2 1.8 1.8 3.4-3.7" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

/** The arrow circle for carrying on with what the user has entered or chosen. */
export function ContinueCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="M5.3 8h5.4M8.6 5.9 10.7 8l-2.1 2.1" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

/** The arrow circle pointing left, the reverse of the continue circle, for going back to the one before. */
export function BackCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="M10.7 8H5.3M7.4 5.9 5.3 8l2.1 2.1" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

/** The single-card circle, one rounded card inside the ring, for showing one item at a time. The lines circle is its partner for showing everything as a list. */
export function OneAtATimeCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><rect x="5.7" y="5.7" width="4.6" height="4.6" rx="1" strokeLinejoin="round" /></svg>;
}

/** The skip circle, a right-pointing triangle against a vertical bar, for setting a question aside without answering it. The triangle is filled so it reads differently from the outlined arrow of the continue circle. */
export function SkipCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="M5.9 5.7v4.6l3.1-2.3z" fill="currentColor" strokeLinejoin="round" /><path d="M10.5 5.8v4.4" strokeLinecap="round" /></svg>;
}

/** The eye circle for looking over the work Basil has done so far. The lens is a plain almond with a filled pupil, in the same circle and stroke as the other decision icons. */
export function ViewWorkCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="M5 8c.9-1.4 1.9-2.1 3-2.1S10.1 6.6 11 8c-.9 1.4-1.9 2.1-3 2.1S5.9 9.4 5 8Z" strokeLinejoin="round" /><circle cx="8" cy="8" r=".95" fill="currentColor" stroke="none" /></svg>;
}

/** The lines circle for opening a list of logged detail, such as the diagnostic logs of a run. */
export function WorkLogCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="M5.6 6.3h4.8M5.6 8h4.8M5.6 9.7h3" strokeLinecap="round" /></svg>;
}

/** The circular arrow for running a turn again. The open arc is the icon's own outer circle, the same 5.7 radius as the other circles, with the arrowhead in the gap, so it reads as a refresh arrow and not as a circle holding a smaller arrow. */
export function RetryCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><path d="M13.16 5.59A5.7 5.7 0 1 1 9.76 2.58" strokeLinecap="round" /><path d="M8.85 .8 9.76 2.58 7.98 3.49" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

/** The exclamation circle for reporting a problem. */
export function ReportCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="M8 5.3v3.2" strokeLinecap="round" /><circle cx="8" cy="10.6" r=".6" fill="currentColor" stroke="none" /></svg>;
}

/** The diagonal arrow circle, pointing up and to the right, for moving something out of the page into a window of its own. */
export function PopOutCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="M6.2 9.8 9.8 6.2M7.3 6.2h2.5v2.5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

/** The diagonal arrow circle, pointing down and to the left, the reverse of the pop-out circle, for bringing a window's content back into the page. */
export function DockCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="M9.8 6.2 6.2 9.8M6.2 7.3v2.5h2.5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

/** The cross circle for refusing one approval or answering no. */
export function DenyCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="m5.9 5.9 4.2 4.2M10.1 5.9 5.9 10.1" strokeLinecap="round" /></svg>;
}

/** The slashed circle for dismissing something without answering it, so it leaves the list for good. It differs from the cross circle, which refuses one request or removes one answer, and from the skip circle, which only sets a question aside. */
export function DismissCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="M4.2 11.8 11.8 4.2" strokeLinecap="round" /></svg>;
}

/** The sliders circle for opening a window's settings: two sliders with a knob each, inside the same ring as the other circles. */
export function SettingsCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="M5.2 6.4h5.6M5.2 9.6h5.6" strokeLinecap="round" /><circle cx="6.9" cy="6.4" r="1" fill="currentColor" stroke="none" /><circle cx="9.1" cy="9.6" r="1" fill="currentColor" stroke="none" /></svg>;
}

/** The microphone circle for listening or capturing audio, and for muting it. */
export function MicrophoneCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><rect x="6.9" y="4.7" width="2.2" height="3.9" rx="1.1" fill="currentColor" stroke="none" /><path d="M5.9 8.2a2.1 2.1 0 0 0 4.2 0M8 10.3v1" strokeLinecap="round" /></svg>;
}

/** The microphone circle with a slash through it, for a microphone that is muted. */
export function MicrophoneMutedCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><rect x="6.9" y="4.7" width="2.2" height="3.9" rx="1.1" fill="currentColor" stroke="none" /><path d="M5.9 8.2a2.1 2.1 0 0 0 4.2 0M8 10.3v1" strokeLinecap="round" /><path d="M4.3 11.7 11.7 4.3" strokeLinecap="round" strokeWidth="1.6" /></svg>;
}


/** The archive circle: a lidded box inside the ring, the same shape the sidebar uses for Archive, for putting a finished task away without losing it. */
export function ArchiveCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="M5.1 5.9h5.8v1.5H5.1z" strokeLinejoin="round" /><path d="M5.7 7.4v2.9h4.6V7.4M7.2 8.7h1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

/** The trash circle, the same can the sidebar uses for Delete, for removing a task for good. It is drawn in the error color by its button, so it never reads as the stop circle. */
export function DeleteCircleIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.7" /><path d="M5.5 6.1h5M7.2 6.1v-.8h1.6v.8" strokeLinecap="round" strokeLinejoin="round" /><path d="M6.1 6.1l.3 4.1h3.2l.3-4.1" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
