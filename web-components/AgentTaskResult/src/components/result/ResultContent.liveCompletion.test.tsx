// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayableAgentTask, StructuredFile } from '../../types';
import type {
  AgentTaskArtifactHttpResponse,
  AgentTaskPresentationSummary,
} from '../../artifacts/artifactContract';
import ResultContent from './ResultContent';
import { resetPendingFollowUpsForTests } from '../../store/pendingFollowUps';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('../../services/bridge', () => ({
  openExternalUrl: vi.fn(),
  openFile: vi.fn(),
}));

const apiMocks = vi.hoisted(() => ({
  getReasoningModels: vi.fn().mockResolvedValue({
    models: [
      { id: 'local-qwen-3.5', name: 'Qwen 3.5', display_name: 'Qwen 3.5', provider: 'local', category: 'local', is_api_model: false },
      { id: 'gpt-5-mini', name: 'GPT-5 mini', display_name: 'GPT-5 mini', provider: 'openai', category: 'api', is_api_model: true },
    ],
    current_model: 'local-qwen-3.5',
    api_models_enabled: true,
  }),
  saveAgentTaskAsSkill: vi.fn(),
  submitAgentTaskFeedback: vi.fn(),
  isApiReady: vi.fn().mockReturnValue(false),
  getPendingFollowUps: vi.fn().mockResolvedValue({ follow_ups: [] }),
}));

vi.mock('../../services/api', () => apiMocks);

const completedTask: DisplayableAgentTask = {
  agentTaskId: 'task-1',
  originalPrompt: 'Summarize the report',
  status: 'completed',
  result: 'The report has been summarized.',
  structuredFiles: [],
  referencePaths: [],
  agentTaskHistory: [],
  progressSteps: [],
  executionTimeline: [{
    id: 'step-1',
    type: 'step',
    timestamp: '2026-07-30T12:00:00Z',
    content: 'Read the report',
    metadata: { progress_step: 'Read the report' },
  }],
  stepDetails: [],
  showWorkflowPlan: false,
  isStreaming: false,
  checkpointAvailable: false,
  thinkingSegments: [{ iteration: 1, text: 'I will review the report.', isComplete: true }],
  delegatedProviderReportCards: [],
};

const presentationSummary: AgentTaskPresentationSummary = {
  agentTaskId: 'task-1',
  lifecycle: 'completed',
  workflow: {},
  artifacts: [],
  artifactCount: 0,
  verificationStatus: 'resolved',
  requiresUserAttention: false,
  delegatedProviderReportCards: [],
};

const reportArtifact: AgentTaskArtifactHttpResponse = {
  artifact_id: 'report-artifact',
  display_name: 'report.md',
  local_path: '/tmp/report.md',
  artifact_kind: 'file',
  operation: 'create',
  lifecycle: 'ready',
  preview: { capability: 'unknown' },
  verification: { status: 'unknown' },
};

const reportFile: StructuredFile = {
  name: 'report.md',
  path: '/tmp/report.md',
  operation: 'create',
  artifact: reportArtifact,
};


describe('live turn completion', () => {
  it('folds the running turn into the earlier-work row on the same mounted view when the result arrives', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      const running = { ...completedTask, status: 'processing', result: '', isStreaming: true, thinkingSegments: [{ iteration: 1, text: 'Reviewing.', isComplete: false }] } as DisplayableAgentTask;
      act(() => { root.render(<ResultContent agentTask={running} onRetry={() => {}} onContinue={() => {}} />); });
      expect(container.querySelector('.earlier-work-row')).toBeNull();
      expect(container.querySelector('.thinking-segments')).not.toBeNull();
      act(() => { root.render(<ResultContent agentTask={completedTask} onRetry={() => {}} onContinue={() => {}} />); });
      expect(container.querySelector('.earlier-work-row')).not.toBeNull();
      expect(container.querySelector('.thinking-segments')).toBeNull();
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
