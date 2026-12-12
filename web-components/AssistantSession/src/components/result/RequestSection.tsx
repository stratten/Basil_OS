import { useState } from 'react';
import ExecutionDisclosureChevron from '@shared/disclosure/ExecutionDisclosureChevron';
import ExpandableClamp from '@shared/disclosure/ExpandableClamp';

export function RequestSection({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="assistant-session-result__section">
      <button type="button" className="assistant-session-result__section-toggle" aria-expanded={expanded} onClick={() => setExpanded((prev) => !prev)}>
        <span aria-hidden="true">
          <ExecutionDisclosureChevron expanded={expanded} color="var(--secondary, #4c7bf0)" />
        </span>
        <span>Request</span>
      </button>
      <ExpandableClamp expanded={expanded} collapsedLines={4} className="assistant-session-result__request-body">
        {text}
      </ExpandableClamp>
    </div>
  );
}
