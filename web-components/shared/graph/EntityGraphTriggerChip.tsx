import { useCallback, useEffect, useState } from 'react';
import { BasilModalDialog } from '../dialogs/BasilModalDialog';
import { fetchRecordGraphContext } from './entityGraphApi';
import EntityGraphPanel from './EntityGraphPanel';
import type { GraphNavigationAdapter } from './types';
import './entity-graph-panel.css';

export interface EntityGraphTriggerChipProps {
  entityType: 'agent_task' | 'todo' | 'meeting' | 'conversation' | 'contact' | 'checklist_item';
  sourceRecordId: string | null | undefined;
  navigation?: GraphNavigationAdapter;
  refreshToken?: number;
  disabled?: boolean;
  title?: string;
}

export default function EntityGraphTriggerChip({
  entityType,
  sourceRecordId,
  navigation,
  refreshToken = 0,
  disabled = false,
  title = 'Linked Work & Entities',
}: EntityGraphTriggerChipProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [totalCount, setTotalCount] = useState(0);
  const [suggestedCount, setSuggestedCount] = useState(0);
  const [localRefresh, setLocalRefresh] = useState(0);

  const loadCounts = useCallback(async () => {
    if (!sourceRecordId) {
      setTotalCount(0);
      setSuggestedCount(0);
      return;
    }
    try {
      const data = await fetchRecordGraphContext(entityType, sourceRecordId);
      const edges = data.neighborhood?.edges ?? [];
      const attributes = data.neighborhood?.attributes ?? [];
      const relatedWork = data.related_work ?? [];
      const incoming = data.incoming_annotations ?? [];
      setTotalCount(edges.length + attributes.length + relatedWork.length + incoming.length);
      const suggested =
        edges.filter((edge) => edge.state === 'suggested').length +
        attributes.filter((attr) => attr.state === 'suggested').length;
      setSuggestedCount(suggested);
    } catch {
      // Keep previous counts quietly if graph endpoint is temporarily unreachable.
    }
  }, [entityType, sourceRecordId]);

  useEffect(() => {
    void loadCounts();
  }, [loadCounts, refreshToken, localRefresh]);

  if (!sourceRecordId) return null;

  const tooltip =
    suggestedCount > 0
      ? `${title} (${totalCount} linked, ${suggestedCount} suggested)`
      : totalCount > 0
        ? `${title} (${totalCount})`
        : title;

  return (
    <>
      <button
        type="button"
        className={`shared-graph-trigger-chip${totalCount > 0 ? ' shared-graph-trigger-chip--active' : ''}`}
        disabled={disabled}
        title={tooltip}
        aria-label={tooltip}
        aria-haspopup="dialog"
        aria-expanded={modalOpen}
        onClick={() => setModalOpen(true)}
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="4" cy="4.5" r="2" />
          <circle cx="12" cy="4.5" r="2" />
          <circle cx="8" cy="12" r="2" />
          <path d="M6 4.5h4M5.1 6.2l1.8 4M10.9 6.2l-1.8 4" />
        </svg>
        {totalCount > 0 && (
          <span className="shared-graph-trigger-chip__count">{totalCount}</span>
        )}
        {suggestedCount > 0 && (
          <span className="shared-graph-trigger-chip__dot" aria-hidden="true" />
        )}
      </button>

      {modalOpen && (
        <BasilModalDialog
          title={title}
          size="wide"
          onClose={() => {
            setModalOpen(false);
            setLocalRefresh((n) => n + 1);
          }}
          testId="shared-graph-trigger-modal"
        >
          <EntityGraphPanel
            entityType={entityType}
            sourceRecordId={sourceRecordId}
            navigation={navigation}
            refreshToken={refreshToken + localRefresh}
            defaultExpanded
            embeddedInModal
            title={title}
          />
        </BasilModalDialog>
      )}
    </>
  );
}
