import { useId, useState, type ReactNode } from 'react';
import CollapsibleRegion from './CollapsibleRegion';
import ExecutionDisclosureChevron from './ExecutionDisclosureChevron';

interface DisclosureSectionProps {
  /** The label of the button that opens and closes the section. */
  summary: ReactNode;
  /** Controlled state. Leave undefined for the section to keep its own. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Whether an uncontrolled section starts open. */
  defaultOpen?: boolean;
  /** The frame around the button and the body. */
  className?: string;
  summaryClassName?: string;
  /** The element inside the animated region that holds the children, for the padding, border and scrolling of the body. It always also has `basil-disclosure-section__body`, which keeps the margins of the children inside it so the height animation includes them. */
  bodyClassName?: string;
  /** Wraps the summary in one span, which is right for a plain label. Set false when the summary is several elements that the consumer's CSS lays out itself, such as a label and a time. */
  summaryWrapped?: boolean;
  children: ReactNode;
}

/**
 * A disclosure that eases its height open and closed, in place of the native `details` element, which cannot animate: it hides its content at once when it closes. The summary is a real button with `aria-expanded` and `aria-controls`, so it works from the keyboard, and its chevron takes the summary's text color. The body stays mounted while closed, like the native element, but is inert and hidden from assistive technology.
 *
 * Moving from `details`: the frame is `className`, so a rule written for the details element keeps working on it. A rule for `summary` or `> summary` becomes one for `.basil-disclosure-section__summary`, and a rule for a direct child of the details element becomes one for a direct child of `.basil-disclosure-section__body`. A container that spaces its children with `gap` also spaces the closed body, so give the space as padding on the body instead.
 */
export default function DisclosureSection({
  summary,
  open: controlledOpen,
  onOpenChange,
  defaultOpen = false,
  className,
  summaryClassName,
  bodyClassName,
  summaryWrapped = true,
  children,
}: DisclosureSectionProps) {
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const bodyId = useId();
  const open = controlledOpen ?? ownOpen;

  function toggle() {
    if (controlledOpen === undefined) setOwnOpen(!open);
    onOpenChange?.(!open);
  }

  return (
    <div className={className}>
      <button
        type="button"
        className={['basil-disclosure-section__summary', summaryClassName].filter(Boolean).join(' ')}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={toggle}
      >
        <ExecutionDisclosureChevron expanded={open} color="currentColor" />
        {summaryWrapped ? <span>{summary}</span> : summary}
      </button>
      <CollapsibleRegion expanded={open} id={bodyId}>
        <div className={['basil-disclosure-section__body', bodyClassName].filter(Boolean).join(' ')}>{children}</div>
      </CollapsibleRegion>
    </div>
  );
}
