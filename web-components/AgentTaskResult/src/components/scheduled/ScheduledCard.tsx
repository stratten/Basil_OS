import { useId, type ReactNode } from 'react';

interface Props {
  /** Names what the card holds, shown small above it. */
  label: string;
  children: ReactNode;
  className?: string;
}

/** A bordered panel in the scheduled-task detail view, with a small label above its content. The task's text and its schedule facts each sit in one, so the view reads as separate parts the way the Settings sections do, instead of loose text on the page. */
export default function ScheduledCard({ label, children, className }: Props) {
  const labelId = useId();
  return (
    <section className={['scheduled-card', className].filter(Boolean).join(' ')} aria-labelledby={labelId}>
      <h4 className="scheduled-card__label" id={labelId}>{label}</h4>
      {children}
    </section>
  );
}
