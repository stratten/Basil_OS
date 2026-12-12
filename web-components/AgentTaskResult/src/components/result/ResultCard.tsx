import type { ReactNode } from 'react';
import { CopyButtonGroup } from './CopyButtons';

/**
 * The boxed Result of a turn, drawn the same for the latest turn and for an earlier one: a filled header band across the top holding the label, an optional badge and the copy buttons, and the answer in a plain body below it.
 * The band keeps `data-run-section="result"`, which the run overview and search jump to.
 */
export function ResultCard({
  label,
  badge,
  copyText,
  children,
}: {
  label: string;
  /** Shown beside the label, such as the Provisional badge. */
  badge?: ReactNode;
  /** The text the copy buttons copy. */
  copyText: string;
  children: ReactNode;
}) {
  return (
    <div className="result-card emphasis-card">
      <div className="result-header result-card__band" data-run-section="result">
        <span className="result-label">{label}</span>
        {badge}
        <CopyButtonGroup text={copyText} />
      </div>
      <div className="result-container result-card__body">
        {children}
      </div>
    </div>
  );
}
