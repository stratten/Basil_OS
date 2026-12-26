export interface TrashIconProps {
  size?: number;
}

/** The trash can for every delete control that shows an icon instead of the word. It draws in the current text color, so a control sets the color. */
export function TrashIcon({ size = 14 }: TrashIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }} aria-hidden="true">
      <path d="M2.5 4h11M5.5 4V2.5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V4" />
      <path d="M3.5 4l.7 9.5a1 1 0 0 0 1 .9h5.6a1 1 0 0 0 1-.9L12.5 4" />
      <line x1="6.5" y1="7" x2="6.5" y2="12" />
      <line x1="9.5" y1="7" x2="9.5" y2="12" />
    </svg>
  );
}

export default TrashIcon;
