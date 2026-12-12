import { useCallback, useEffect, useState } from 'react';
import MarkdownRenderer from '../MarkdownRenderer';
import ExecutionDisclosureChevron from '@shared/disclosure/ExecutionDisclosureChevron';
import ExpandableMaxHeight from '@shared/disclosure/ExpandableMaxHeight';
import { parseDecisionsMessage } from '../interaction/decisionsMessage';
import SubmittedDecisions from '../interaction/SubmittedDecisions';
import AgentTaskOriginChip from './AgentTaskOriginChip';

interface Props {
  originalPrompt: string;
  displayPromptMarkdown?: string;
  originType?: string;
  originId?: string;
}

// The collapsed height of the request preview, in pixels (a little over three lines of the request type).
const COLLAPSED_REQUEST_HEIGHT = 60;

export function hasClippedRequestContent(scrollHeight: number, clientHeight: number): boolean {
  return scrollHeight - clientHeight > 2;
}

export default function RequestDisplay({
  originalPrompt,
  displayPromptMarkdown,
  originType,
  originId,
}: Props) {
  const [isExpanded, setIsExpanded] = useState(false);
  const [hasOverflow, setHasOverflow] = useState(false);
  const content = displayPromptMarkdown?.trim() || originalPrompt;
  // A follow-up that carries the user's checklist decisions shows them as the decisions they are.
  const sentDecisions = parseDecisionsMessage(content);

  useEffect(() => {
    setIsExpanded(false);
  }, [content]);

  const detectOverflow = useCallback(
    (preview: HTMLElement) => hasClippedRequestContent(preview.scrollHeight, COLLAPSED_REQUEST_HEIGHT),
    [],
  );

  if (!content) return null;

  return (
    <section className="request-display">
      <div className="request-display-label-row">
        <div className="request-display-label">Request</div>
        <AgentTaskOriginChip originType={originType} originId={originId} />
      </div>
      <ExpandableMaxHeight
        expanded={isExpanded}
        collapsedHeight={COLLAPSED_REQUEST_HEIGHT}
        contentClassName={`request-display-content${hasOverflow ? ' has-overflow' : ''}`}
        onOverflowChange={setHasOverflow}
        detectOverflow={detectOverflow}
        contentKey={content}
      >
        {sentDecisions ? <SubmittedDecisions decisions={sentDecisions} /> : <MarkdownRenderer content={content} variant="request" />}
      </ExpandableMaxHeight>
      {hasOverflow && (
        <button
          type="button"
          className="request-display-toggle"
          aria-expanded={isExpanded}
          onClick={() => setIsExpanded(current => !current)}
        >
          <span>{isExpanded ? 'Hide full request' : 'Show full request'}</span>
          <ExecutionDisclosureChevron expanded={isExpanded} />
        </button>
      )}
    </section>
  );
}
