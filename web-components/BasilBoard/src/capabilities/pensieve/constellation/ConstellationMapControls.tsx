import ConstellationCenterPicker from './ConstellationCenterPicker';
import type { ConstellationMode } from './constellationScene';
import './constellation-map-controls.css';

export interface ConstellationHubCandidate {
  id: string;
  displayName: string;
  entityType: string;
  degree: number;
}

export interface ConstellationMapControlsProps {
  layoutMode: ConstellationMode;
  onLayoutModeChange: (mode: ConstellationMode) => void;
  rendererMode: '2d' | '3d';
  onRendererModeChange: (mode: '2d' | '3d') => void;
  canGoBack: boolean;
  canGoForward: boolean;
  backTitle: string;
  forwardTitle: string;
  onGoBack: () => void;
  onGoForward: () => void;
  hubCandidates: readonly ConstellationHubCandidate[];
  /** The item the map is currently centered on, when it is among the candidates. */
  centerId: string | null;
  onCenterOn: (hub: ConstellationHubCandidate) => void;
  /** Items with an open question for the user, and every item waiting on the user, in this view. The triage buttons appear only when there are some or triage is already running. */
  decisionCount?: number;
  waitingCount?: number;
  triageActive?: boolean;
  onStartTriage?: (scope: 'decisions' | 'all') => void;
  onEndTriage?: () => void;
  /** Replies and decisions the user has drafted but not sent, across every item. */
  draftCount?: number;
  sendingDrafts?: boolean;
  onSendDrafts?: () => void;
  /** What the last send did, shown beside the button until dismissed. */
  draftMessage?: { text: string; isError: boolean } | null;
  onDismissDraftMessage?: () => void;
}

function NavArrow({ direction }: { direction: 'back' | 'forward' }) {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d={direction === 'back' ? 'M10.25 3.5L5.75 8L10.25 12.5' : 'M5.75 3.5L10.25 8L5.75 12.5'}
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export default function ConstellationMapControls({
  layoutMode,
  onLayoutModeChange,
  rendererMode,
  onRendererModeChange,
  canGoBack,
  canGoForward,
  backTitle,
  forwardTitle,
  onGoBack,
  onGoForward,
  hubCandidates,
  centerId,
  onCenterOn,
  decisionCount = 0,
  waitingCount = 0,
  triageActive = false,
  onStartTriage,
  onEndTriage,
  draftCount = 0,
  sendingDrafts = false,
  onSendDrafts,
  draftMessage = null,
  onDismissDraftMessage,
}: ConstellationMapControlsProps) {
  const showTriage = Boolean(onStartTriage) && (waitingCount > 0 || triageActive);
  // Everything waiting on the user includes the open decisions, so a second button is only useful when it would add items.
  const showTriageAll = waitingCount > decisionCount;

  return (
    <div className="constellation-map-controls">
      <div className="constellation-map-controls__cluster" role="group" aria-label="Map navigation history">
        <button
          type="button"
          className="pensieve-btn pensieve-btn--subtle constellation-nav-btn"
          aria-label="Navigate back"
          title={backTitle}
          disabled={!canGoBack}
          onClick={onGoBack}
        >
          <NavArrow direction="back" />
        </button>
        <button
          type="button"
          className="pensieve-btn pensieve-btn--subtle constellation-nav-btn"
          aria-label="Navigate forward"
          title={forwardTitle}
          disabled={!canGoForward}
          onClick={onGoForward}
        >
          <NavArrow direction="forward" />
        </button>
      </div>

      <div className="constellation-map-controls__cluster">
        <div className="pensieve-segmented" role="group" aria-label="Constellation layout">
          <button
            type="button"
            className={`pensieve-seg-btn${layoutMode === 'solar_system' ? ' pensieve-seg-btn--active' : ''}`}
            aria-pressed={layoutMode === 'solar_system'}
            title="One item in the middle with what it is linked to arranged in rings around it"
            onClick={() => onLayoutModeChange('solar_system')}
          >
            Focus Solar System
          </button>
          <button
            type="button"
            className={`pensieve-seg-btn${layoutMode === 'clusters' ? ' pensieve-seg-btn--active' : ''}`}
            aria-pressed={layoutMode === 'clusters'}
            title="Everything in this view, grouped into clusters"
            onClick={() => onLayoutModeChange('clusters')}
          >
            Global Clusters
          </button>
        </div>
        <div className="pensieve-segmented" role="group" aria-label="Constellation renderer">
          <button
            type="button"
            className={`pensieve-seg-btn${rendererMode === '2d' ? ' pensieve-seg-btn--active' : ''}`}
            aria-pressed={rendererMode === '2d'}
            onClick={() => onRendererModeChange('2d')}
          >
            2D SVG
          </button>
          <button
            type="button"
            className={`pensieve-seg-btn${rendererMode === '3d' ? ' pensieve-seg-btn--active' : ''}`}
            aria-pressed={rendererMode === '3d'}
            onClick={() => onRendererModeChange('3d')}
          >
            3D WebGL
          </button>
        </div>
      </div>

      {hubCandidates.length > 0 && (
        <div className="constellation-map-controls__cluster constellation-map-controls__center">
          <ConstellationCenterPicker hubCandidates={hubCandidates} centerId={centerId} onCenterOn={onCenterOn} />
        </div>
      )}

      {showTriage && (
        <div className="constellation-map-controls__cluster constellation-map-controls__trailing">
          {triageActive ? (
            <button
              type="button"
              className="pensieve-btn pensieve-btn--active"
              aria-pressed
              title="Stop stepping through items"
              onClick={onEndTriage}
            >
              End triage
            </button>
          ) : (
            <>
              {decisionCount > 0 && (
                <button
                  type="button"
                  className="pensieve-btn"
                  title="Step through the items with an open decision for you, one at a time"
                  onClick={() => onStartTriage?.('decisions')}
                >
                  {`Triage decisions (${decisionCount})`}
                </button>
              )}
              {(showTriageAll || decisionCount === 0) && (
                <button
                  type="button"
                  className="pensieve-btn"
                  title="Step through every item waiting on you, open decisions first"
                  onClick={() => onStartTriage?.('all')}
                >
                  {`Triage all (${waitingCount})`}
                </button>
              )}
            </>
          )}
        </div>
      )}

      {onSendDrafts && (draftCount > 0 || draftMessage) && (
        <div className={`constellation-map-controls__cluster${showTriage ? '' : ' constellation-map-controls__trailing'}`}>
          {draftCount > 0 && (
            <button
              type="button"
              className="pensieve-btn pensieve-btn--active"
              disabled={sendingDrafts}
              title="Review every reply and decision you have drafted, then send them. Decisions under the same task go together in one message."
              onClick={onSendDrafts}
            >
              {sendingDrafts ? 'Sending...' : `Send drafts (${draftCount})`}
            </button>
          )}
          {draftMessage && (
            <span
              className={`constellation-map-controls__status${draftMessage.isError ? ' is-error' : ''}`}
              role={draftMessage.isError ? 'alert' : 'status'}
            >
              {draftMessage.text}
              <button type="button" className="constellation-map-controls__status-close" aria-label="Dismiss message" onClick={onDismissDraftMessage}>
                ×
              </button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
