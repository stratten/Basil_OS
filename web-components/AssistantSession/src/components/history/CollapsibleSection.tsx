import { useState, type ReactNode } from 'react';
import CollapsiblePresence from '@shared/disclosure/CollapsiblePresence';
import ExecutionDisclosureChevron from '@shared/disclosure/ExecutionDisclosureChevron';

export function CollapsibleSection({
  title,
  defaultOpen = false,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="assistant-output-history-collapsible">
      <button type="button" className="assistant-output-history-collapsible__header" aria-expanded={open} onClick={() => setOpen((prev) => !prev)}>
        <span>
          <span className="assistant-output-history-collapsible__chevron" aria-hidden="true">
            <ExecutionDisclosureChevron expanded={open} color="var(--secondary, #4c7bf0)" />
          </span>
          {title}
        </span>
      </button>
      <CollapsiblePresence visible={open}>
        <div className="assistant-output-history-collapsible__body">{children}</div>
      </CollapsiblePresence>
    </div>
  );
}
