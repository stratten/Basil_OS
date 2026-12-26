import { useId, useState, type ReactNode } from 'react';
import CollapsibleRegion from '@shared/disclosure/CollapsibleRegion';
import ExecutionDisclosureChevron from '@shared/disclosure/ExecutionDisclosureChevron';

interface OverviewDockSectionProps {
  /** The card class of the section being docked, so its own spacing and colors still apply. */
  className: string;
  ariaLabel: string;
  /** What the bar shows while the section is folded: a title and its counts. */
  header: ReactNode;
  /** Controls that sit beside the folded bar instead of inside it, because a button cannot hold another button. */
  actions?: ReactNode;
  children: ReactNode;
}

/**
 * A section of the run overview that sits docked at the foot of the tray as a folded bar, the mirror of the pinned checklist bar at the top. It starts folded, so it costs one line until the reader opens it, and the task map above it is the only part of the tray that scrolls.
 */
export default function OverviewDockSection({ className, ariaLabel, header, actions, children }: OverviewDockSectionProps) {
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();

  const toggle = (
    <button
      type="button"
      className="overview-dock-section__toggle"
      aria-expanded={expanded}
      aria-controls={bodyId}
      onClick={() => setExpanded(open => !open)}
    >
      <span className="overview-dock-section__header">{header}</span>
      <ExecutionDisclosureChevron expanded={expanded} color="currentColor" />
    </button>
  );

  return (
    <section className={`${className} overview-dock-section${expanded ? ' is-expanded' : ''}`} aria-label={ariaLabel}>
      {actions ? (
        <div className="overview-dock-section__bar">
          {toggle}
          <span className="overview-dock-section__actions">{actions}</span>
        </div>
      ) : toggle}
      <CollapsibleRegion expanded={expanded} id={bodyId}>
        <div className="overview-dock-section__body">{children}</div>
      </CollapsibleRegion>
    </section>
  );
}
