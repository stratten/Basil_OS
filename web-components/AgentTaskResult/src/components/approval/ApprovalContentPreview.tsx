import type { ApprovalContentPreviewEntry } from '../../types';

interface Props {
  entries: ApprovalContentPreviewEntry[] | undefined;
}

/** What a send or post would say: the recipient, the subject and the message read from the call, and anything the agent added for the person to read, such as the text of a saved draft that the call only names. The agent's text is labeled as the agent's, because Basil cannot check it against what is sent. Long text keeps its line breaks and scrolls inside the card. */
export default function ApprovalContentPreview({ entries }: Props) {
  if (!entries || entries.length === 0) return null;

  return (
    <div className="approval-section approval-content-preview" role="group" aria-label="What will be sent">
      <div className="approval-content-preview__heading">What will be sent</div>
      {entries.map((entry, index) => {
        const fromAgent = entry.source === 'agent';
        const long = entry.label === 'Message' || fromAgent;
        return (
          <div key={`${entry.label}-${index}`} className="approval-content-preview__row">
            <div className="approval-content-preview__label">{entry.label}</div>
            <div className={long ? 'approval-content-preview__value approval-content-preview__value--message' : 'approval-content-preview__value'}>
              {entry.value}
            </div>
            {fromAgent && <div className="approval-content-preview__note" role="note">Written by the agent. Basil has not checked it against what is sent.</div>}
            {entry.truncated && <div className="approval-content-preview__note" role="note">Shortened here. The full text is longer than this card shows.</div>}
          </div>
        );
      })}
    </div>
  );
}
