import { useContext, useId, useMemo, useRef } from 'react';
import { SurfaceActivityContext } from '../../services/useFilesPickedHandler';
import { useStandingRules, useStandingRulesCounts } from '../../store/standingRulesStore';
import {
  closeStandingRulesPopover,
  openStandingRulesPopover,
  useStandingRulesPopoverState,
} from '../../store/standingRulesViewStore';
import OverviewDockSection from '../OverviewDockSection';
import StandingRulesPopoverModal from './StandingRulesPopoverModal';

interface StandingRulesOverviewSectionProps {
  rootTaskId: string;
}

const OVERVIEW_RULE_LIMIT = 4;

/**
 * Compact right-rail overview of active and suggested standing rules inside ExecutionDetailTray, opening the shared StandingRulesPopoverModal.
 */
export default function StandingRulesOverviewSection({ rootTaskId }: StandingRulesOverviewSectionProps) {
  const openBtnRef = useRef<HTMLButtonElement>(null);
  const ownerId = useId();
  const surfaceIsActive = useContext(SurfaceActivityContext);
  const { entry } = useStandingRules(rootTaskId);
  const counts = useStandingRulesCounts(rootTaskId);
  const popover = useStandingRulesPopoverState();
  const isOpen = surfaceIsActive
    && popover.openForRootId === rootTaskId
    && popover.source === 'overview'
    && (popover.ownerId === ownerId || popover.ownerId === null);

  const visibleChainRules = useMemo(() => {
    const chain = entry.snapshot?.chain_rules ?? [];
    return chain.filter((rule) => rule.state === 'active' || rule.state === 'suggested');
  }, [entry.snapshot]);

  const totalRelevant = counts.chain_active + counts.chain_paused + counts.suggested_total + counts.global_active;
  if (totalRelevant === 0 && visibleChainRules.length === 0) return null;

  const rows = visibleChainRules.slice(0, OVERVIEW_RULE_LIMIT);

  return (
    <OverviewDockSection
      className="standing-rules-overview"
      ariaLabel="Standing Rules"
      header={(
        <>
          <span className="standing-rules-overview__title">Standing Rules</span>
          <span className="standing-rules-overview__count">
            {counts.chain_active} for this agent · {counts.global_active} global
          </span>
          {counts.suggested_total > 0 && (
            <span className="standing-rules-overview__flag">
              {counts.suggested_total} suggested
            </span>
          )}
        </>
      )}
    >
      {entry.state === 'error' && (
        <p className="standing-rules-overview__error" role="alert">
          Standing rules could not be refreshed. {entry.error}
        </p>
      )}
      {rows.length > 0 && (
        <ul className="standing-rules-overview__rows" aria-label="Rules for this agent">
          {rows.map((rule) => (
            <li key={rule.id}>
              <button
                type="button"
                className={`standing-rules-overview__row${rule.state === 'suggested' ? ' standing-rules-overview__row--suggested' : ''}${!rule.enabled && rule.state === 'active' ? ' standing-rules-overview__row--paused' : ''}`}
                onClick={() => openStandingRulesPopover(rootTaskId, { focusRuleId: rule.id, source: 'overview', ownerId })}
              >
                <span className="standing-rules-overview__row-title">
                  {rule.title || rule.body}
                </span>
                {rule.state === 'suggested' && <span className="standing-rules-overview__row-tag">Suggested</span>}
                {rule.state === 'active' && !rule.enabled && <span className="standing-rules-overview__row-tag">Paused</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button
        ref={openBtnRef}
        type="button"
        className="standing-rules-overview__open"
        onClick={() => openStandingRulesPopover(rootTaskId, { source: 'overview', ownerId })}
      >
        {visibleChainRules.length > rows.length ? `Manage all ${visibleChainRules.length} rules` : 'Manage rules'}
      </button>
      <StandingRulesPopoverModal
        rootTaskId={rootTaskId}
        isOpen={isOpen}
        anchorRef={openBtnRef}
        focusRuleId={popover.focusRuleId}
        preferredPlacement="below"
        onClose={closeStandingRulesPopover}
      />
    </OverviewDockSection>
  );
}
