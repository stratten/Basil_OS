import DisclosureSection from '@shared/disclosure/DisclosureSection';
import MarkdownRenderer from '../MarkdownRenderer';
import type { SubmittedDecision } from './decisionsMessage';

/**
 * The decisions a user sent, laid out the way they were asked: the item and its question, the choice made, anything the user typed in their own words, and the draft Basil proposed behind a disclosure. The choices use the same cards as the question flow, already selected.
 */
export default function SubmittedDecisions({ decisions }: { decisions: readonly SubmittedDecision[] }) {
  return (
    <ul className="submitted-decisions" aria-label={decisions.length === 1 ? 'Decision sent' : 'Decisions sent'}>
      {decisions.map((decision, index) => {
        const indicator = decision.selected.length > 1 ? 'checkbox' : 'radio';
        return (
          <li key={`${decision.itemId}-${index}`} className="submitted-decision">
            <span className="submitted-decision__title">{decision.title}</span>
            <p className="submitted-decision__question">{decision.question}</p>
            {decision.selected.length > 0 && (
              <ul className="checkpoint-options submitted-decision__choices" aria-label="Chosen">
                {decision.selected.map(option => (
                  <li key={option} className="checkpoint-choice-card selected">
                    <span className={`checkpoint-choice-indicator checkpoint-choice-indicator--${indicator}`} aria-hidden="true" />
                    <span className="checkpoint-choice-body">
                      <span className="checkpoint-choice-title">{option}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {decision.ownWords !== '' && (
              <div className="submitted-decision__words">
                <span className="submitted-decision__words-label">{decision.selected.length > 0 ? 'Other' : 'In your own words'}</span>
                <p className="submitted-decision__words-text">{decision.ownWords}</p>
              </div>
            )}
            {decision.selected.length === 0 && decision.ownWords === '' && <p className="submitted-decision__none">No answer</p>}
            {decision.details !== '' && (
              <DisclosureSection
                className="checkpoint-details"
                summaryClassName="checkpoint-details-summary"
                bodyClassName="checkpoint-prompt checkpoint-details-body submitted-decision__details"
                summary="What Basil proposed"
              >
                <MarkdownRenderer content={decision.details} variant="checkpoint" />
              </DisclosureSection>
            )}
          </li>
        );
      })}
    </ul>
  );
}
