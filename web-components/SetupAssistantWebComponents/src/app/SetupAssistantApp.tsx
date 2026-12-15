import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'

import SidebarResizeHandle from '@shared/disclosure/SidebarResizeHandle'
import { useSidebarResize } from '@shared/disclosure/useSidebarResize'

import { SetupAgendaSidebar } from '@/components/agenda/SetupAgendaSidebar'
import { agendaSelectionMessage } from '@/components/agenda/agendaPillState'
import { BasilArtifactPanel } from '@/components/conversation/BasilArtifactPanel'
import { BasilConversation } from '@/components/conversation/BasilConversation'
import { OrientationInterstitial } from '@/components/discovery/OrientationInterstitial'
import { ExpressSetup } from '@/components/express/ExpressSetup'
import { applyNativeExpressItems, nativeHandledItemIds } from '@/components/express/expressNativeHotkeys'
import type { ComfortLevel } from '@/components/express/expressTypes'
import { GuidedSetup } from '@/components/guided/GuidedSetup'
import { GUIDED_TOTAL_STEP_COUNT } from '@/components/guided/guidedCatalog'
import { emptyGuidedAnswers, guidedProfileBasics, guidedProfileContext, type GuidedProfileAnswers } from '@/components/guided/guidedAnswers'
import { IntroAndPrivacy } from '@/components/intro/IntroAndPrivacy'
import { SetupFlavorChooser, type SetupFlavor } from '@/components/intro/SetupFlavorChooser'
import { WelcomeIntro } from '@/components/intro/WelcomeIntro'
import { ResumeChoice } from '@/components/resume/ResumeChoice'
import { LocalModelFailureBanner } from '@/components/layout/LocalModelFailureBanner'
import { SetupShell } from '@/components/layout/SetupShell'
import { SetupStepActions } from '@/components/layout/SetupStepActions'
import { StarterDownloadsStatus } from '@/components/layout/StarterDownloadsStatus'
import { StageTransition } from '@/components/transitions/StageTransition'
import { SetupWrapUpPanel } from '@/components/wrapup/SetupWrapUpPanel'
import { wrapUpProblemFrom } from '@/components/wrapup/WrapUpProblemNotice'
import { saveGuidedProfileBasics } from '@/services/api'
import { closeSetupAssistant, notifySetupAssistantReady, reportProblem, showDiagnosticLogs } from '@/services/bridge'
import {
  type SetupAgendaConfirmationResolution,
  useSetupAssistantStore,
} from '@/state/setupAssistantStore'
import type { SetupSessionAgendaItem } from '@/state/setupAssistantStore'
import type { SetupToolApprovalState } from '@/types'

import { useSetupAgentStream } from './hooks/useSetupAgentStream'
import { useSetupCompletion } from './hooks/useSetupCompletion'
import { useSavedSetupSession } from './hooks/useSavedSetupSession'
import { useSetupProgressSaver } from './hooks/useSetupProgressSaver'
import { useSetupDiscovery } from './hooks/useSetupDiscovery'
import { useSetupObservations } from './hooks/useSetupObservations'
import { useSetupProposalActions } from './hooks/useSetupProposalActions'
import {
  EMAIL_METADATA_CONTEXT_PROMPT,
  SETUP_CONVERSATION_START_PROMPT,
} from './setupAssistantPrompts'

// Both setup styles open with only the two steps that need the person's decision before a conversation can start. Learning preferences, hotkeys, and working style are asked inside the conversation, as agenda items.
const SHORT_INTRO_STEPS = ['downloads', 'model'] as const

// Top-level orchestrator for the setup assistant experience. Owns the
// composition of five behavioral hooks (stream, observations, discovery,
// proposals, completion) plus three small "glue" handlers that wire the
// hooks together for each user-driven moment (intro -> orientation,
// orientation -> conversation, user typed a message). All heavy logic
// lives in the hooks; this file is intentionally thin so the shape of
// the app — which stages exist, which props each stage view takes, when
// the stage transition runs — stays visible at a glance.

export function SetupAssistantApp() {
  const store = useSetupAssistantStore()
  const {
    startStream,
    abort,
    buildRequest,
    isOrientationAgentSettled,
    resetOrientationSettled,
  } = useSetupAgentStream({ store })
  const { handleAgendaConfirmationResolved } = useSetupObservations({ store, startStream })
  const {
    fetchDiscoveryFactsForOrientation,
    collectOptionalEmailMetadataIfUseful,
    isDiscoveryFetching,
  } = useSetupDiscovery({ store })
  const { handleReceiptAction, handleApproveAll } = useSetupProposalActions({ store, startStream })
  const { handleFinish, handleSkip } = useSetupCompletion({ store, buildRequest, abort })
  useSetupProgressSaver({ store })
  // Set once the person leaves orientation, so a discovery sweep that finishes later does not start the orientation stream over their conversation.
  const orientationLeftRef = useRef(false)
  const { offeredSession, resume: resumeSavedSession, startOver: startOverFromTheTop } = useSavedSetupSession({
    store,
    startStream,
    onResumed: () => { orientationLeftRef.current = true },
  })
  // True while newly proposed agenda items are animating in; the first Basil message waits for it so the agenda lands before the reply types in.
  const [isAgendaEntering, setIsAgendaEntering] = useState(false)
  // Which of the manual flow's steps opens first. 'model' is where Express hands over when it cannot set up the thinking model itself.
  const [introStartStep, setIntroStartStep] = useState<'downloads' | 'model'>('downloads')
  // YOLO is the All-in plan with its own heading, so the comfort level alone cannot tell the two paths apart.
  const [isYoloPath, setIsYoloPath] = useState(false)
  // Which of the two setup styles the person picked on the very first screen. Null until they pick. Temporary, while the two styles are compared.
  const [flavor, setFlavor] = useState<SetupFlavor | null>(null)
  const [guidedAnswers, setGuidedAnswers] = useState<GuidedProfileAnswers>(emptyGuidedAnswers)
  // True when the person stepped back from the model screens, so the questions reopen on the last one with their answers intact.
  const [reopenGuidedAtEnd, setReopenGuidedAtEnd] = useState(false)
  const receiptActionRef = useRef(handleReceiptAction)
  const approveAllRef = useRef(handleApproveAll)
  const agendaConfirmationResolutionRef = useRef(handleAgendaConfirmationResolved)
  const setAgendaSidebarCollapsedRef = useRef(store.setAgendaSidebarCollapsed)
  const applyEventRef = useRef(store.applyEvent)
  receiptActionRef.current = handleReceiptAction
  approveAllRef.current = handleApproveAll
  agendaConfirmationResolutionRef.current = handleAgendaConfirmationResolved
  setAgendaSidebarCollapsedRef.current = store.setAgendaSidebarCollapsed
  applyEventRef.current = store.applyEvent

  const invokeReceiptAction = useCallback((proposalId: string, approvalState: SetupToolApprovalState) => {
    receiptActionRef.current(proposalId, approvalState)
  }, [])

  const invokeApproveAll = useCallback((proposalIds: string[]) => {
    approveAllRef.current(proposalIds)
  }, [])

  const invokeAgendaConfirmationResolution = useCallback((
    confirmationId: string,
    resolution: SetupAgendaConfirmationResolution,
  ) => {
    agendaConfirmationResolutionRef.current(confirmationId, resolution)
  }, [])

  const toggleAgendaSidebar = useCallback((collapsed: boolean) => {
    setAgendaSidebarCollapsedRef.current(collapsed)
  }, [])

  // Kept stable so the memoized agenda does not redraw on every stream event. The ref always points at this render's handler.
  const userMessageRef = useRef<(content: string) => void>(() => {})
  const selectAgendaItem = useCallback((item: SetupSessionAgendaItem) => {
    userMessageRef.current(agendaSelectionMessage(item))
  }, [])
  const savedSoFar = useMemo(
    () => Object.values(store.state.pendingProposals)
      .filter(proposal => proposal.approvalState === 'executed')
      .map(proposal => proposal.receipt.title),
    [store.state.pendingProposals],
  )

  const closeArtifact = useCallback((artifactId: string) => {
    applyEventRef.current({
      kind: 'artifact_closed',
      payload: { artifact_id: artifactId },
      created_at: new Date().toISOString(),
    })
  }, [])

  useEffect(() => {
    notifySetupAssistantReady()
  }, [])

  const handleIntroContinue = (initialMessage: string, interactionStyle: string[] = []) => {
    store.setInteractionStyle(interactionStyle)
    resetOrientationSettled()
    orientationLeftRef.current = false
    store.setStage('orientation')
    if (initialMessage) {
      store.appendUserMessage(initialMessage)
    }
    void (async () => {
      const facts = await fetchDiscoveryFactsForOrientation()
      // The person may have continued past orientation while the sweep ran. Starting the orientation stream now would cut off their conversation.
      if (orientationLeftRef.current) return
      startStream(initialMessage, facts, 'deterministic_discovery', 'orientation')
    })()
  }

  const openManualSetup = (startStep: 'downloads' | 'model') => {
    setIntroStartStep(startStep)
    store.setStage('intro_and_privacy')
  }

  // The first screen stays reachable after a path is chosen, so someone partway through step by step can still switch to the quick route.
  const backToPathChooser = () => {
    if (flavor === 'guided_questions') {
      setReopenGuidedAtEnd(true)
      store.setStage('guided')
      return
    }
    store.setStage('welcome')
  }

  const chooseFlavor = (chosen: SetupFlavor) => {
    setFlavor(chosen)
    if (chosen === 'guided_questions') {
      setReopenGuidedAtEnd(false)
      store.setStage('guided')
    }
  }

  // Lets the person try the other style. Their answers are kept, so nothing typed is lost.
  const switchSetupStyle = () => {
    setFlavor(null)
    store.setStage('welcome')
  }

  const finishGuidedQuestions = (answers: GuidedProfileAnswers) => {
    store.setGuidedProfile(guidedProfileContext(answers))
    const basics = guidedProfileBasics(answers)
    if (basics.preferred_name || basics.job_title) {
      // Saving the name and role is a convenience. A failure must not stop the person from finishing setup, and the agent still receives the answers.
      void saveGuidedProfileBasics(basics).catch(error => console.warn('Could not save the name and role from the questions.', error))
    }
    openManualSetup('downloads')
  }

  const startExpressSetup = (comfort: ComfortLevel, isYolo = false) => {
    setIsYoloPath(isYolo)
    store.setExpressComfort(comfort)
    store.setStage('express')
  }

  // Orientation is only reached from the step-by-step intro, so Back returns there. The running orientation stream is stopped and its output dropped so it cannot land on the intro or repeat when the person continues again.
  const handleOrientationBack = () => {
    orientationLeftRef.current = true
    abort()
    store.leaveOrientation('intro_and_privacy')
  }

  const handleOrientationContinue = () => {
    orientationLeftRef.current = true
    store.setStage('conversation')
    startStream(SETUP_CONVERSATION_START_PROMPT, undefined, 'agent_synthesis', 'conversation')
  }

  // Runs the last thing the user said again, for the failure banner's Try again. Before the user has said anything it re-sends an empty message for the current stage.
  const handleRetryLastTurn = () => {
    const lastUserMessage = [...store.state.messages].reverse().find(message => message.role === 'user')
    store.applyEvent({
      kind: 'turn_started',
      payload: {},
      created_at: new Date().toISOString(),
    })
    startStream(lastUserMessage?.content ?? '')
  }

  const handleUserMessage = (content: string, preliminaryStatusMessage?: string | null) => {
    store.appendUserMessage(content)
    store.setStage('conversation')
    // Optimistically flip the working indicator on in the same frame
    // as the user's bubble. Without this, anything between here and
    // the backend's first SSE byte reads as dead air to the user:
    // for Dill-shaped chips that path includes a multi-second
    // sent-email-metadata pre-flight (collectOptionalEmailMetadataIfUseful)
    // before we even open the agent stream, plus the POST round-trip
    // and the agent's first LLM call before `turn_started` lands and
    // sets isStreaming itself. Synthesizing the same `turn_started`
    // event locally is idempotent — when the real one arrives over
    // SSE it re-applies the same state (no visible change) and the
    // agent's first narrate_progress then upgrades the indicator's
    // label from the generic line to its specific narration.
    store.applyEvent({
      kind: 'turn_started',
      payload: {},
      created_at: new Date().toISOString(),
    })
    if (preliminaryStatusMessage?.trim()) {
      store.applyEvent({
        kind: 'progress_narration',
        payload: { message: preliminaryStatusMessage.trim() },
        created_at: new Date().toISOString(),
      })
    }
    void (async () => {
      const discoveryFacts = await collectOptionalEmailMetadataIfUseful(content)
      startStream(
        discoveryFacts ? `${content}\n\n${EMAIL_METADATA_CONTEXT_PROMPT}` : content,
        discoveryFacts,
        'agent_synthesis',
        'conversation',
        undefined,
        preliminaryStatusMessage,
      )
    })()
  }

  userMessageRef.current = handleUserMessage

  const orientationReady = (
    store.state.setupStage === 'orientation'
    && isOrientationAgentSettled
    && !isDiscoveryFetching
    && !store.state.isStreaming
  )
  const hasActiveArtifact = Boolean(store.state.activeArtifact?.is_open)

  const agendaResize = useSidebarResize({
    side: 'start',
    defaultWidth: 240,
    minWidth: 180,
    maxWidth: 400,
    maxViewportFraction: 0.36,
    storageKey: 'basil.sidebar.setup-agenda.width',
    disabled: store.state.setupStage !== 'conversation' || store.state.isAgendaSidebarCollapsed,
  })

  const artifactResize = useSidebarResize({
    side: 'end',
    defaultWidth: 340,
    minWidth: 240,
    maxWidth: 520,
    maxViewportFraction: 0.42,
    storageKey: 'basil.sidebar.setup-artifact.width',
    disabled: store.state.setupStage !== 'conversation' || !hasActiveArtifact,
  })

  const agendaResizeHandle = useMemo(() => (
    !store.state.isAgendaSidebarCollapsed ? (
      <SidebarResizeHandle
        side="start"
        ariaLabel="Resize setup agenda sidebar"
        width={agendaResize.width}
        minWidth={agendaResize.minWidth}
        maxWidth={agendaResize.maxWidth}
        {...agendaResize.resizeHandleProps}
      />
    ) : null
  ), [agendaResize.maxWidth, agendaResize.minWidth, agendaResize.resizeHandleProps, agendaResize.width, store.state.isAgendaSidebarCollapsed])

  const artifactResizeHandle = useMemo(() => (
    hasActiveArtifact ? (
      <SidebarResizeHandle
        side="end"
        ariaLabel="Resize setup artifact panel"
        width={artifactResize.width}
        minWidth={artifactResize.minWidth}
        maxWidth={artifactResize.maxWidth}
        {...artifactResize.resizeHandleProps}
      />
    ) : null
  ), [artifactResize.maxWidth, artifactResize.minWidth, artifactResize.resizeHandleProps, artifactResize.width, hasActiveArtifact])

  const renderCurrentSetupStage = () => {
    if (store.state.setupStage === 'welcome' && offeredSession) {
      return <ResumeChoice session={offeredSession} onResume={resumeSavedSession} onStartOver={startOverFromTheTop} />
    }

    if (store.state.setupStage === 'welcome' && flavor === null) {
      return <SetupFlavorChooser onChoose={chooseFlavor} />
    }

    if (store.state.setupStage === 'guided') {
      return (
        <GuidedSetup
          answers={guidedAnswers}
          onAnswersChange={setGuidedAnswers}
          startAtLastQuestion={reopenGuidedAtEnd}
          onFinished={finishGuidedQuestions}
          onSwitchStyle={switchSetupStyle}
        />
      )
    }

    if (store.state.setupStage === 'welcome') {
      return (
        <WelcomeIntro
          onSwitchStyle={switchSetupStyle}
          onChooseManual={() => openManualSetup('downloads')}
          onChooseSelf={comfort => startExpressSetup(comfort)}
          onChooseYolo={() => startExpressSetup('all_in', true)}
        />
      )
    }

    if (store.state.setupStage === 'express') {
      return (
        <ExpressSetup
          comfort={store.state.expressComfort ?? 'cautious'}
          isYolo={isYoloPath}
          nativeHandledIds={nativeHandledItemIds()}
          nativeApplier={applyNativeExpressItems}
          onSelectModelAccess={store.setModelAccess}
          onFinished={() => handleIntroContinue('')}
          onChooseManual={() => openManualSetup('model')}
          onBackToStart={backToPathChooser}
        />
      )
    }

    if (store.state.setupStage === 'intro_and_privacy') {
      return (
        <IntroAndPrivacy
          selectedModelAccess={store.state.setupAgentModelAccess}
          onSelectModelAccess={store.setModelAccess}
          onContinue={handleIntroContinue}
          initialStep={introStartStep}
          steps={SHORT_INTRO_STEPS}
          stepNumbering={flavor === 'guided_questions' ? { offset: GUIDED_TOTAL_STEP_COUNT - SHORT_INTRO_STEPS.length, total: GUIDED_TOTAL_STEP_COUNT } : undefined}
          onBackToStart={backToPathChooser}
          onContextImported={store.mergeImportedContext}
          onContextImportUndone={store.clearImportedProfile}
        />
      )
    }

    if (store.state.setupStage === 'orientation') {
      return (
        <OrientationInterstitial
          observations={store.state.observations}
          orientationReady={orientationReady}
          isDiscoveryFetching={isDiscoveryFetching}
          isAgentStreaming={store.state.isStreaming}
          latestProgressNarration={store.state.latestProgressNarration}
          importedContext={store.state.importedContext}
          onReadyForConversation={handleOrientationContinue}
          onBack={handleOrientationBack}
        />
      )
    }

    if (store.state.setupStage === 'conversation') {
      return (
        <>
          <div
            className={
              'setup-workspace'
              + (hasActiveArtifact ? ' with-artifact' : '')
              + (store.state.isAgendaSidebarCollapsed ? ' with-collapsed-agenda' : '')
              + (agendaResize.isResizing || artifactResize.isResizing ? ' basil-sidebar--resizing' : '')
            }
            style={{
              '--setup-agenda-width': `${agendaResize.width}px`,
              '--setup-artifact-width': `${artifactResize.width}px`,
            } as CSSProperties}
          >
            <SetupAgendaSidebar
              items={store.state.sessionAgenda}
              isCollapsed={store.state.isAgendaSidebarCollapsed}
              onToggleCollapsed={toggleAgendaSidebar}
              onEntranceChange={setIsAgendaEntering}
              isAgentWorking={store.state.isStreaming}
              onSelectItem={selectAgendaItem}
              savedSoFar={savedSoFar}
              resizeHandle={agendaResizeHandle}
            />
            <BasilConversation
              messages={store.state.messages}
              chips={store.state.currentChips}
              chipsMultiSelect={store.state.currentChipsMultiSelect}
              observations={store.state.observations}
              pendingProposals={store.state.pendingProposals}
              isStreaming={store.state.isStreaming}
              workingPrimaryLabel={store.state.latestProgressNarration?.message ?? null}
              workingActivityLabel={store.state.lastStreamActivity?.label ?? null}
              trackedAgentTasks={store.state.trackedAgentTasks}
              trackedAssistantSessions={store.state.trackedAssistantSessions}
              holdMessageReveal={isAgendaEntering}
              onUserMessage={handleUserMessage}
              onReceiptAction={invokeReceiptAction}
              onApproveAll={invokeApproveAll}
              onAgendaConfirmationResolved={invokeAgendaConfirmationResolution}
            />
            <BasilArtifactPanel
              artifact={store.state.activeArtifact}
              pendingProposals={store.state.pendingProposals}
              onClose={closeArtifact}
              onReceiptAction={invokeReceiptAction}
              resizeHandle={artifactResizeHandle}
            />
          </div>
          <SetupStepActions>
            <p className="setup-done-hint">
              Done wraps up what we have covered so far. Skip setup for now, at the top, leaves without a wrap-up, and you can come back to it.
            </p>
            <button type="button" className="secondary-button setup-done-button" onClick={handleFinish}>
              Done with setup
            </button>
          </SetupStepActions>
        </>
      )
    }

    return (
      <>
        <SetupWrapUpPanel
          wasSkipped={store.state.wasSkipped}
          wrapUpProposal={store.state.wrapUpProposal}
          isFinalizingWrapUp={store.state.isFinalizingWrapUp}
          finalizeError={store.state.finalizeError}
          savedInteractionStyle={store.state.interactionStyle}
          importedContext={store.state.importedContext}
          problem={wrapUpProblemFrom(store.state.localModelFailure, store.state.errorMessage)}
          onShowLogs={detail => showDiagnosticLogs('setup_assistant', detail)}
          onReport={detail => reportProblem('setup_assistant', detail)}
        />
        <SetupStepActions>
          <button type="button" className="primary-button setup-close-button" onClick={closeSetupAssistant}>
            Close
          </button>
        </SetupStepActions>
      </>
    )
  }

  return (
    <SetupShell
      setupStage={store.state.setupStage}
      hasActiveArtifact={hasActiveArtifact}
      onSkip={handleSkip}
      onReportProblem={() => reportProblem('setup_assistant_footer')}
    >
      {/* On the wrap-up screen the conversation is over, so the banner's Try again has nothing to retry. The wrap-up panel shows an unresolved problem itself. */}
      {store.state.setupStage !== 'wrap_up' && (store.state.localModelFailure ? (
        <LocalModelFailureBanner
          failure={store.state.localModelFailure}
          onRetry={handleRetryLastTurn}
          onChooseAnotherRoute={() => openManualSetup('downloads')}
          onReport={detail => reportProblem('setup_assistant', detail)}
          onShowLogs={detail => showDiagnosticLogs('setup_assistant', detail)}
        />
      ) : (
        store.state.errorMessage && <div className="error-banner">{store.state.errorMessage}</div>
      ))}

      {/* The first screen has its own Model downloads step, so this status panel appears only on the wrap-up screen. */}
      {store.state.setupStage === 'wrap_up' && <StarterDownloadsStatus />}

      <StageTransition stageKey={store.state.setupStage}>
        {renderCurrentSetupStage()}
      </StageTransition>
    </SetupShell>
  )
}
