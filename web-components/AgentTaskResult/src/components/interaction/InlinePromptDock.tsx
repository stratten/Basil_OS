import { useEffect, useRef, type ReactNode } from 'react';
import CollapsiblePresence from '@shared/disclosure/CollapsiblePresence';

interface Props {
  /** True while the prompt is waiting on the reader. The dock eases open when it turns true and closed when it turns false. */
  visible: boolean;
  /** Changes whenever a different prompt takes the place of the last one, so the page brings it into view again. */
  promptKey: string;
  /** What the group is called for assistive technology. */
  label: string;
  children: ReactNode;
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function PromptBody({ promptKey, label, children }: Omit<Props, 'visible'>) {
  const bodyRef = useRef<HTMLDivElement>(null);

  // A prompt that appears below the fold is not seen, so once the region has finished opening the page scrolls to it. It waits for the opening to finish because the region is clipped to its animated height until then, and scrolling to a clipped element would scroll the clip itself. The region's own size is the signal, not a delay, and a prompt that is already open is not scrolled to again until a different one arrives.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return undefined;
    const frame = body.closest<HTMLElement>('.basil-collapsible-region');
    // The region's content includes the spacing above the prompt, so the region has finished opening when it is as tall as that.
    const content = body.closest<HTMLElement>('.basil-collapsible-region__content');
    const reveal = () => body.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    if (!frame || !content || typeof ResizeObserver === 'undefined') {
      reveal();
      return undefined;
    }
    let revealed = false;
    const observer = new ResizeObserver(() => {
      if (revealed || frame.offsetHeight < content.offsetHeight - 1) return;
      revealed = true;
      observer.disconnect();
      reveal();
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [promptKey]);

  return (
    <div ref={bodyRef} className="inline-prompt-dock" role="group" aria-label={label}>
      {children}
    </div>
  );
}

/**
 * A prompt that is waiting on the reader, embedded in the request itself at the end of its scrolling body, so answering it is part of reading the task and not a popup over it. It is the counterpart of the decisions dock: it eases open when the prompt arrives and closed when it is answered, instead of popping in and out, and the card inside it brings its own frame.
 */
export default function InlinePromptDock({ visible, promptKey, label, children }: Props) {
  return (
    <CollapsiblePresence visible={visible} className="inline-prompt-dock-region">
      <PromptBody promptKey={promptKey} label={label}>{children}</PromptBody>
    </CollapsiblePresence>
  );
}
