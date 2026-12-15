import { useContext, useId, useRef } from 'react';
import { SurfaceActivityContext } from '../../services/useFilesPickedHandler';
import { useStandingRules, useStandingRulesCounts } from '../../store/standingRulesStore';
import {
  closeStandingRulesPopover,
  toggleStandingRulesPopover,
  useStandingRulesPopoverState,
} from '../../store/standingRulesViewStore';
import StandingRulesPopoverModal from './StandingRulesPopoverModal';

interface StandingRulesPillProps {
  rootTaskId: string;
  disabled?: boolean;
}

/**
 * Compact composer pill showing active standing rules for this agent and pending suggestions. Opens the anchored StandingRulesPopoverModal.
 */
export default function StandingRulesPill({ rootTaskId, disabled = false }: StandingRulesPillProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const ownerId = useId();
  const surfaceIsActive = useContext(SurfaceActivityContext);
  useStandingRules(rootTaskId);
  const counts = useStandingRulesCounts(rootTaskId);
  const popover = useStandingRulesPopoverState();
  const matchesOwner = popover.ownerId === ownerId || (popover.ownerId === null && !disabled);
  const isOpen = surfaceIsActive
    && popover.openForRootId === rootTaskId
    && (popover.source === 'composer' || popover.source === 'callout')
    && matchesOwner;

  const activeTotal = counts.chain_active;
  const suggestedTotal = counts.suggested_total;
  const label = activeTotal > 0 ? `Rules (${activeTotal})` : 'Rules';
  const ariaLabel = suggestedTotal > 0
    ? `Standing rules: ${activeTotal} active, ${suggestedTotal} suggested`
    : `Standing rules: ${activeTotal} active`;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`standing-rules-pill${activeTotal > 0 ? ' standing-rules-pill--active' : ''}${suggestedTotal > 0 ? ' standing-rules-pill--suggested' : ''}`}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label={ariaLabel}
        title="View or edit standing rules for this agent"
        onClick={() => toggleStandingRulesPopover(rootTaskId, 'composer', ownerId)}
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 4h10M3 8h7M3 12h5" />
          <circle cx="12.5" cy="11.5" r="2" />
        </svg>
        <span>{label}</span>
        {suggestedTotal > 0 && (
          <span className="standing-rules-pill__dot" aria-hidden="true">
            {suggestedTotal}
          </span>
        )}
      </button>
      <StandingRulesPopoverModal
        rootTaskId={rootTaskId}
        isOpen={isOpen}
        anchorRef={buttonRef}
        focusRuleId={popover.focusRuleId}
        preferredPlacement="above"
        onClose={closeStandingRulesPopover}
      />
    </>
  );
}
