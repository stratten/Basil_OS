import { describe, expect, it } from 'vitest';
import type { TimelineEntry } from '../../types';
import type { AgentRunPresentation, AgentRunStage } from './agentRunPresentation';
import { deriveAgentRunOverviewPresentation, deriveAgentRunPresentation } from './agentRunPresentation';

function stage(id: string, overrides: Partial<AgentRunStage>): AgentRunStage {
  return Object.assign({
    id,
    kind: 'phase' as const,
    label: id,
    state: 'completed' as const,
    startedAt: '2026-08-10T12:00:00Z',
  }, overrides);
}

describe('deriveAgentRunOverviewPresentation', () => {
  it('deduplicates detailed phase activity, attaches documents, and appends the outcome', () => {
    const presentation: AgentRunPresentation = {
      terminalState: 'completed',
      stages: [
        stage('analysis-start', { phase: 'analysis', label: 'Analyzing request', state: 'active' }),
        stage('analysis-complete', { phase: 'analysis', label: 'Analyzing request', state: 'completed', completedAt: '2026-08-10T12:00:01Z' }),
        stage('tool-search', { kind: 'tool', label: 'Search sources' }),
        stage('report', { kind: 'artifact', label: 'report.md', artifactId: 'artifact-report' }),
        stage('execution-start', { phase: 'execution', label: 'Executing agent task', state: 'active' }),
        stage('execution-complete', { phase: 'execution', label: 'Executing agent task', state: 'completed' }),
        stage('outcome', { kind: 'outcome', label: 'Delivered report', state: 'completed' }),
      ],
    };

    expect(deriveAgentRunOverviewPresentation(presentation)).toEqual({
      terminalState: 'completed',
      activityCount: 7,
      artifactCount: 1,
      stages: [
        {
          id: 'overview:preparation',
          kind: 'phase',
          label: 'Preparing approach',
          state: 'completed',
          startedAt: '2026-08-10T12:00:00Z',
          completedAt: '2026-08-10T12:00:01Z',
          artifactCount: 1,
        },
        {
          id: 'overview:execution',
          kind: 'phase',
          label: 'Completing task',
          state: 'completed',
          startedAt: '2026-08-10T12:00:00Z',
          completedAt: '2026-08-10T12:00:00Z',
          artifactCount: 0,
        },
        {
          id: 'overview:outcome',
          kind: 'outcome',
          label: 'Delivered report',
          state: 'completed',
          startedAt: '2026-08-10T12:00:00Z',
          completedAt: undefined,
          artifactCount: 0,
        },
      ],
    });
  });

  it('creates a terminal overview for a completed task with no timeline entries', () => {
    expect(deriveAgentRunOverviewPresentation({ stages: [], terminalState: 'completed' })).toMatchObject({
      terminalState: 'completed',
      activityCount: 0,
      artifactCount: 0,
      stages: [
        expect.objectContaining({ kind: 'outcome', label: 'Run completed', state: 'completed' }),
      ],
    });
  });

  it('treats a partial terminal outcome as completed run progress rather than a failure', () => {
    const presentation = deriveAgentRunPresentation([
      {
        type: 'step',
        timestamp: '2026-08-10T12:00:00Z',
        content: 'Working',
        metadata: { progress_phase: 'Execution', progress_status: 'running' },
      },
    ], 'failed', false, 'partial');

    expect(presentation.terminalState).toBe('completed');
    expect(presentation.stages).toEqual([
      expect.objectContaining({ kind: 'phase', state: 'completed' }),
      expect.objectContaining({ kind: 'outcome', label: 'Partial result', state: 'completed' }),
    ]);
  });

  it('normalizes recovered failed phases when the run completed successfully', () => {
    const overview = deriveAgentRunOverviewPresentation({
      terminalState: 'completed',
      stages: [
        stage('setup', { phase: 'routing', state: 'failed' }),
        stage('execution', { phase: 'execution', state: 'completed' }),
        stage('outcome', { kind: 'outcome', label: 'Run completed', state: 'completed' }),
      ],
    });

    expect(overview.stages.filter(item => item.kind === 'phase')).toEqual([
      expect.objectContaining({ label: 'Preparing request', state: 'completed' }),
      expect.objectContaining({ label: 'Completing task', state: 'completed' }),
    ]);
  });

  it('keeps an exchange with the user as its own chronological stage instead of merging it into a phase', () => {
    const timeline: TimelineEntry[] = [
      { id: 'exec-1', type: 'step', timestamp: '2026-10-04T23:39:00Z', content: 'Searching', metadata: { progress_phase: 'execution' } },
      {
        id: 'user_interaction_cp',
        type: 'step',
        timestamp: '2026-10-04T23:40:02Z',
        content: 'Which hotel?',
        detail_kind: 'user_interaction',
        metadata: {
          progress_step: 'You answered',
          user_interaction: { interaction_id: 'cp', kind: 'clarification', status: 'answered', prompt: 'Which hotel?', asked_at: '2026-10-04T23:40:02Z', response: 'La Fantaisie' },
        },
      },
      { id: 'exec-2', type: 'step', timestamp: '2026-10-04T23:45:00Z', content: 'Searching shops', metadata: { progress_phase: 'execution' } },
    ];

    const presentation = deriveAgentRunPresentation(timeline, 'processing', true);
    const overview = deriveAgentRunOverviewPresentation(presentation);

    expect(presentation.stages.map(item => item.kind)).toEqual(['phase', 'interaction', 'phase']);
    expect(overview.stages.map(item => [item.kind, item.label])).toEqual([
      ['phase', 'Completing task'],
      ['interaction', 'Basil asked'],
      ['phase', 'Continuing task'],
    ]);
    expect(overview.stages[1]).toMatchObject({ state: 'completed', interaction: { response: 'La Fantaisie' } });
  });

  const approvalEntry = (id: string, timestamp: string, status = 'approved'): TimelineEntry => ({
    id: `user_interaction_${id}`,
    type: 'step',
    timestamp,
    content: 'Run a command',
    detail_kind: 'user_interaction',
    metadata: { user_interaction: { interaction_id: id, kind: 'approval', status, prompt: 'Run a command', asked_at: timestamp } },
  });
  const toolStartEntry = (id: string, timestamp: string): TimelineEntry => ({
    id,
    type: 'tool_start',
    timestamp,
    content: 'Running a tool',
    detail_kind: 'tool_input',
    correlation_id: id,
  });
  // Stored by the backend as epoch seconds before it wrote ISO timestamps; these used to sort after everything else.
  const legacyApprovalActivity = (id: string, epochSeconds: number, title: string): TimelineEntry => ({
    id,
    type: 'step',
    timestamp: epochSeconds as unknown as string,
    content: title,
    metadata: { progress_phase: 'approval_waiting' },
  });

  const automaticApprovalEntry = (id: string, timestamp: string): TimelineEntry => ({
    id: `user_interaction_${id}`,
    type: 'step',
    timestamp,
    content: 'Run a command',
    detail_kind: 'user_interaction',
    metadata: { user_interaction: { interaction_id: id, kind: 'approval', status: 'approved', prompt: 'Run a command', asked_at: timestamp, automatic: true } },
  });
  const documentEntry = (id: string, timestamp: string): TimelineEntry => ({
    id,
    type: 'step',
    timestamp,
    content: `Created ${id}`,
    detail_kind: 'artifact',
    artifact: { artifactId: id, displayName: `${id}.md` },
  } as TimelineEntry);

  it('places a note where Basil read it, so work done while the note waited stays above it', () => {
    const noteEntry: TimelineEntry = {
      id: 'user_interaction_note-1',
      type: 'step',
      // Saved by an earlier version with the send time as the entry time.
      timestamp: '2026-10-04T23:00:05Z',
      content: 'Use blue paint',
      detail_kind: 'user_interaction',
      metadata: {
        user_interaction: {
          interaction_id: 'note-1',
          kind: 'guidance',
          status: 'resolved',
          prompt: 'Use blue paint',
          asked_at: '2026-10-04T23:00:05Z',
          responded_at: '2026-10-04T23:00:50Z',
        },
      },
    };
    const timeline: TimelineEntry[] = [
      executionEntry('exec-1', '2026-10-04T23:00:00Z'),
      noteEntry,
      toolStartEntry('tool-1', '2026-10-04T23:00:20Z'),
      documentEntry('doc-1', '2026-10-04T23:00:30Z'),
    ];

    const stageIds = deriveAgentRunPresentation(timeline, 'processing', true).stages.map(item => item.id);

    expect(stageIds.slice(-3)).toEqual(['tool:tool-1', 'artifact:doc-1', 'interaction:user_interaction_note-1']);
  });

  it('keeps commands that Basil approved by its own settings out of the overview, so a long run stays one stretch of work', () => {
    const timeline: TimelineEntry[] = [executionEntry('exec-1', '2026-10-04T23:00:00Z')];
    for (let round = 0; round < 20; round += 1) {
      const minute = String(round + 1).padStart(2, '0');
      timeline.push(
        toolStartEntry(`tool-${round}`, `2026-10-04T23:${minute}:10Z`),
        documentEntry(`doc-${round}`, `2026-10-04T23:${minute}:20Z`),
        automaticApprovalEntry(`auto-${round}`, `2026-10-04T23:${minute}:30Z`),
      );
    }
    const overview = deriveAgentRunOverviewPresentation(deriveAgentRunPresentation(timeline, 'processing', true));

    expect(overview.stages.some(item => item.kind === 'interaction')).toBe(false);
    expect(overview.stages.filter(item => item.kind === 'phase')).toHaveLength(1);
    expect(overview.artifactCount).toBe(20);
  });

  it('still shows an approval the reader gave by hand as its own exchange between automatic ones', () => {
    const overview = deriveAgentRunOverviewPresentation(deriveAgentRunPresentation([
      executionEntry('exec-1', '2026-10-04T23:39:00Z'),
      automaticApprovalEntry('auto-1', '2026-10-04T23:39:30Z'),
      approvalEntry('manual-1', '2026-10-04T23:40:00Z'),
      automaticApprovalEntry('auto-2', '2026-10-04T23:40:30Z'),
      toolStartEntry('tool-1', '2026-10-04T23:41:00Z'),
    ], 'processing', true));

    expect(overview.stages.map(item => [item.kind, item.label])).toEqual([
      ['phase', 'Completing task'],
      ['interaction', 'Basil asked to run'],
      ['phase', 'Continuing task'],
    ]);
  });

  it('alternates work and approvals in the order they happened, labeling later work as continuing', () => {
    const presentation = deriveAgentRunPresentation([
      executionEntry('exec-1', '2026-10-04T23:39:00Z'),
      toolStartEntry('tool-1', '2026-10-04T23:39:30Z'),
      approvalEntry('a1', '2026-10-04T23:40:00Z'),
      toolStartEntry('tool-2', '2026-10-04T23:41:00Z'),
      toolStartEntry('tool-3', '2026-10-04T23:41:30Z'),
      approvalEntry('a2', '2026-10-04T23:42:00Z'),
      toolStartEntry('tool-4', '2026-10-04T23:43:00Z'),
    ], 'processing', true);
    const overview = deriveAgentRunOverviewPresentation(presentation);

    expect(overview.stages.map(item => [item.kind, item.label])).toEqual([
      ['phase', 'Completing task'],
      ['interaction', 'Basil asked to run'],
      ['phase', 'Continuing task'],
      ['interaction', 'Basil asked to run'],
      ['phase', 'Continuing task'],
    ]);
    expect(new Set(overview.stages.map(item => item.id)).size).toBe(5);
    expect(overview.stages[4]).toMatchObject({ state: 'active' });
    expect(overview.stages[2]).toMatchObject({ state: 'completed' });
  });

  it('shows a continuing chip right after a resolved approval while the run is still working', () => {
    const presentation = deriveAgentRunPresentation([
      executionEntry('exec-1', '2026-10-04T23:39:00Z'),
      approvalEntry('a1', '2026-10-04T23:40:00Z'),
    ], 'processing', true);

    expect(deriveAgentRunOverviewPresentation(presentation).stages.map(item => [item.kind, item.label, item.state])).toEqual([
      ['phase', 'Completing task', 'completed'],
      ['interaction', 'Basil asked to run', 'completed'],
      ['phase', 'Continuing task', 'active'],
    ]);
  });

  it('keeps a pending approval last without inventing a continuing chip', () => {
    const presentation = deriveAgentRunPresentation([
      executionEntry('exec-1', '2026-10-04T23:39:00Z'),
      approvalEntry('a1', '2026-10-04T23:40:00Z', 'waiting'),
    ], 'processing', true);

    expect(deriveAgentRunOverviewPresentation(presentation).stages.map(item => item.kind)).toEqual(['phase', 'interaction']);
  });

  it('drops approval activity entries that a recorded approval already represents', () => {
    const presentation = deriveAgentRunPresentation([
      executionEntry('exec-1', '2026-10-04T23:39:00Z'),
      legacyApprovalActivity('approval-wait-a1', 1_759_621_190, 'Waiting for your approval'),
      approvalEntry('a1', '2026-10-04T23:40:00Z'),
      legacyApprovalActivity('approval-granted-a1', 1_759_621_250, 'Approval granted'),
    ], 'processing', true);

    expect(presentation.stages.map(item => item.id)).toEqual([
      expect.stringContaining('phase:execution'),
      'interaction:user_interaction_a1',
    ]);
  });

  it('keeps approval activity entries for tasks that have no recorded approval, ordered by their numeric time', () => {
    const presentation = deriveAgentRunPresentation([
      legacyApprovalActivity('approval-granted-old', Date.parse('2026-10-04T23:42:00Z') / 1000, 'Approval granted'),
      executionEntry('exec-1', '2026-10-04T23:39:00Z'),
      legacyApprovalActivity('approval-wait-old', Date.parse('2026-10-04T23:40:00Z') / 1000, 'Waiting for your approval'),
    ], 'completed', false);

    expect(presentation.stages.filter(item => item.kind === 'phase').map(item => item.label)).toEqual([
      'Working',
      'Waiting for your approval',
      'Approval granted',
    ]);
  });

  it('settles a pending exchange once the run is no longer waiting on the user', () => {
    const presentation = deriveAgentRunPresentation([
      {
        id: 'user_interaction_ap',
        type: 'step',
        timestamp: '2026-10-04T23:40:02Z',
        content: 'rm -rf build',
        detail_kind: 'user_interaction',
        metadata: { user_interaction: { interaction_id: 'ap', kind: 'approval', status: 'waiting', prompt: 'rm -rf build' } },
      },
    ], 'completed', false);

    expect(deriveAgentRunOverviewPresentation(presentation).stages).toEqual([
      expect.objectContaining({ kind: 'interaction', label: 'Basil asked to run', state: 'recorded' }),
      expect.objectContaining({ kind: 'outcome', state: 'completed' }),
    ]);
  });

  const pauseEntry = (status: string): TimelineEntry => ({
    id: 'user_interaction_pause-1',
    type: 'step',
    timestamp: '2026-10-04T23:40:02Z',
    content: 'Paused by you',
    detail_kind: 'user_interaction',
    metadata: { user_interaction: { interaction_id: 'pause-1', kind: 'pause', status, prompt: 'Paused by you', asked_at: '2026-10-04T23:40:02Z' } },
  });
  const executionEntry = (id: string, timestamp: string): TimelineEntry => ({
    id,
    type: 'step',
    timestamp,
    content: 'Working',
    metadata: { progress_phase: 'execution' },
  });

  it('puts the processing stage after a resolved pause instead of leaving the pause last', () => {
    const presentation = deriveAgentRunPresentation([
      executionEntry('exec-1', '2026-10-04T23:39:00Z'),
      pauseEntry('resolved'),
    ], 'processing', true);
    const overview = deriveAgentRunOverviewPresentation(presentation);

    expect(overview.stages.map(item => [item.kind, item.state])).toEqual([
      ['phase', 'completed'],
      ['interaction', 'completed'],
      ['phase', 'active'],
    ]);
    expect(new Set(overview.stages.map(item => item.id)).size).toBe(3);
  });

  it('starts a fresh phase stage when work arrives after a pause', () => {
    const presentation = deriveAgentRunPresentation([
      executionEntry('exec-1', '2026-10-04T23:39:00Z'),
      pauseEntry('resolved'),
      executionEntry('exec-2', '2026-10-04T23:45:00Z'),
    ], 'processing', true);
    const overview = deriveAgentRunOverviewPresentation(presentation);

    expect(overview.stages.map(item => item.kind)).toEqual(['phase', 'interaction', 'phase']);
    expect(new Set(overview.stages.map(item => item.id)).size).toBe(3);
  });

  it('keeps a waiting pause last while the run is paused', () => {
    const presentation = deriveAgentRunPresentation([
      executionEntry('exec-1', '2026-10-04T23:39:00Z'),
      pauseEntry('waiting'),
    ], 'paused', false);
    const overview = deriveAgentRunOverviewPresentation(presentation);

    expect(overview.stages.map(item => item.kind)).toEqual(['phase', 'interaction']);
  });

  it('presents a legacy completed-with-warnings outcome as completed', () => {
    const presentation = deriveAgentRunPresentation([], 'completed', false, 'completed_with_warnings');

    expect(presentation.terminalState).toBe('completed');
    expect(presentation.stages).toEqual([
      expect.objectContaining({ kind: 'outcome', label: 'Run completed', state: 'completed' }),
    ]);
  });
});

describe('settling live stage states', () => {
  const phaseEntry = (id: string, timestamp: string, status: string): TimelineEntry => ({
    id,
    type: 'step',
    timestamp,
    content: 'Working',
    metadata: { progress_phase: 'execution', progress_step: 'Working', progress_status: status },
  });
  const waitingApproval: TimelineEntry = {
    id: 'user_interaction_ap',
    type: 'step',
    timestamp: '2026-10-04T23:40:02Z',
    content: 'rm -rf build',
    detail_kind: 'user_interaction',
    metadata: { user_interaction: { interaction_id: 'ap', kind: 'approval', status: 'waiting', prompt: 'rm -rf build' } },
  };

  it('lets a resumed phase become active again after it waited on the user', () => {
    const presentation = deriveAgentRunPresentation([
      phaseEntry('p1', '2026-10-05T10:00:00Z', 'waiting_user_input'),
      phaseEntry('p2', '2026-10-05T10:01:00Z', 'started'),
    ], 'processing', true);

    expect(presentation.stages).toEqual([expect.objectContaining({ kind: 'phase', state: 'active' })]);
  });

  it('records an older waiting phase once newer work has started', () => {
    const presentation = deriveAgentRunPresentation([
      { ...phaseEntry('p1', '2026-10-05T10:00:00Z', 'waiting_user_input'), metadata: { progress_phase: 'routing', progress_step: 'Asking', progress_status: 'waiting_user_input' } },
      phaseEntry('p2', '2026-10-05T10:01:00Z', 'started'),
    ], 'processing', true);

    expect(presentation.stages.map(stage => stage.state)).toEqual(['recorded', 'active']);
  });

  it('keeps an approval waiting while the run is still working', () => {
    const presentation = deriveAgentRunPresentation([waitingApproval], 'processing', true);

    expect(presentation.stages).toEqual([expect.objectContaining({ kind: 'interaction', state: 'waiting' })]);
  });

  it('keeps a question waiting while the task is awaiting input or paused', () => {
    for (const status of ['awaitingInput', 'paused']) {
      const presentation = deriveAgentRunPresentation([waitingApproval], status, false);
      expect(presentation.stages).toEqual([expect.objectContaining({ kind: 'interaction', state: 'waiting' })]);
    }
  });

  it('stops every live state and says the user stopped a canceled run', () => {
    const presentation = deriveAgentRunPresentation([
      phaseEntry('p1', '2026-10-05T10:00:00Z', 'started'),
      { ...waitingApproval, timestamp: '2026-10-05T10:02:00Z' },
    ], 'canceled', false);
    const overview = deriveAgentRunOverviewPresentation(presentation);

    expect(presentation.terminalState).toBe('failed');
    expect(presentation.stoppedByUser).toBe(true);
    expect(presentation.stages).toEqual([
      expect.objectContaining({ kind: 'phase', state: 'recorded' }),
      expect.objectContaining({ kind: 'interaction', state: 'recorded' }),
      expect.objectContaining({ kind: 'outcome', label: 'Run stopped', state: 'failed' }),
    ]);
    expect(overview.stoppedByUser).toBe(true);
    expect(overview.stages.some(stage => stage.state === 'active' || stage.state === 'waiting')).toBe(false);
  });

  it('stops spinning phases while the run waits on the user', () => {
    const presentation = deriveAgentRunPresentation([phaseEntry('p1', '2026-10-05T10:00:00Z', 'started')], 'paused', false);

    expect(presentation.stages).toEqual([expect.objectContaining({ kind: 'phase', state: 'recorded' })]);
  });

  it('labels the fallback outcome of a stopped run', () => {
    const overview = deriveAgentRunOverviewPresentation({ terminalState: 'failed', stoppedByUser: true, stages: [] });

    expect(overview.stages).toEqual([expect.objectContaining({ kind: 'outcome', label: 'Run stopped', state: 'failed' })]);
  });

  it('keeps a pending verification run active instead of showing Run failed', () => {
    const presentation = deriveAgentRunPresentation([], 'failed', false, 'failure', 'pending');

    expect(presentation.terminalState).toBe('active');
    expect(presentation.stages).toEqual([]);
  });
});
