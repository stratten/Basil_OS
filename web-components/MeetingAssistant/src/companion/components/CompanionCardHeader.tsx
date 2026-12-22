import type { ReactNode } from 'react';
import ExecutionDisclosureChevron from '../../../../shared/disclosure/ExecutionDisclosureChevron';
import { ViewWorkCircleIcon } from '../../../../shared/windowChrome/CircleControlIcons';
import { CloseIcon } from '../../components/MeetingIcons';

interface CompanionCardHeaderProps {
  /** The card's name, for example "Insight" or "Proposed To-Do". It is cut off with an ellipsis when the column is narrow, so it never pushes the controls onto another line. */
  title: ReactNode;
  /** What the cut-off title says in full. */
  titleHint?: string;
  /** Where in the meeting this happened, already formatted, for example `[04:12]`. */
  time: string;
  collapsed: boolean;
  /** Without it the card has no fold control and the slot stays empty. */
  onToggleCollapsed?: () => void;
  /** What is being folded, for the tooltip: "note" or "proposal". */
  noun?: string;
  /** Without it the slot stays empty, so the time and the other controls do not move. */
  onShowInTranscript?: () => void;
  /** Without it the slot stays empty. */
  onDismiss?: () => void;
}

/** The top row of every Companion card, always one line and always in the same order: fold caret, title, time, show in transcript, dismiss. A control a card does not offer leaves its slot empty instead of closing the gap, so each element sits in the same place from card to card. */
export default function CompanionCardHeader({ title, titleHint, time, collapsed, onToggleCollapsed, noun = 'note', onShowInTranscript, onDismiss }: CompanionCardHeaderProps) {
  return (
    <header className="companion-item-header">
      {onToggleCollapsed ? (
        <button
          type="button"
          className="meeting-transcript-icon-button companion-item-collapse"
          aria-label={collapsed ? 'Expand' : 'Collapse'}
          title={collapsed ? `Expand this ${noun}` : `Collapse this ${noun}`}
          aria-expanded={!collapsed}
          onClick={onToggleCollapsed}
        >
          <ExecutionDisclosureChevron expanded={!collapsed} color="currentColor" />
        </button>
      ) : (
        <span className="companion-item-header-slot" aria-hidden="true" />
      )}
      <span className="companion-item-kind" title={titleHint}>{title}</span>
      <span className="meeting-transcription-state" title="Where this happened in the meeting">{time}</span>
      {onShowInTranscript ? (
        <button type="button" className="meeting-transcript-icon-button companion-item-show" aria-label="Show in transcript" title="Show in transcript: scroll the transcript to where this came up" onClick={onShowInTranscript}>
          <ViewWorkCircleIcon />
        </button>
      ) : (
        <span className="companion-item-header-slot" aria-hidden="true" />
      )}
      {onDismiss ? (
        <button type="button" className="meeting-transcript-icon-button companion-item-dismiss" aria-label="Dismiss" title="Dismiss" onClick={onDismiss}>
          <CloseIcon />
        </button>
      ) : (
        <span className="companion-item-header-slot" aria-hidden="true" />
      )}
    </header>
  );
}
