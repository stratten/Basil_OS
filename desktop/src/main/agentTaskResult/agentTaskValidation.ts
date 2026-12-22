import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { WindowManager } from '../windows/windowManager';

export const VALIDATION_RUN_HISTORY_ROOT = 'validation-run-history-root';
export const VALIDATION_RUN_HISTORY_MIDDLE = 'validation-run-history-follow-up-1';
export const VALIDATION_RUN_HISTORY_NEWEST = 'validation-run-history-follow-up-2';
export const VALIDATION_MANAGED_HISTORY_TASK = 'validation-managed-history';
export const VALIDATION_LOCAL_PREVIEW_TASK = 'validation-local-preview';

const RUN_FOCUS_EVIDENCE_FILENAME = 'run-history-focus-state.json';
const STANDALONE_RESULT_WINDOW = 'agentTaskResult';

/** Port of `AgentTaskValidationRunFocusState`: what the run-history page reports after a validation focus request. */
export interface ValidationRunFocusState {
  requestId: string;
  rootTaskId: string;
  runId: string;
  requestText: string;
  resultText: string;
  documentPaths: string[];
  artifactIds: string[];
  previewArtifactId: string | null;
  isOverviewOpen: boolean;
}

const identifier = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 && value.length <= 160 ? value : null);
const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 && value.length <= 65_536 ? value : null);
const stringArray = (value: unknown): string[] | null =>
  Array.isArray(value) && value.length <= 128 && value.every((item) => typeof item === 'string') ? (value as string[]) : null;

/** `AgentTaskValidationRunFocusState(bridgePayload:)`: every field is required, and `previewArtifactId` must be present as null or an identifier. */
export function parseValidationRunFocusState(body: Record<string, unknown>): ValidationRunFocusState | null {
  const requestId = identifier(body.requestId);
  const rootTaskId = identifier(body.rootTaskId);
  const runId = identifier(body.runId);
  const requestText = text(body.requestText);
  const resultText = text(body.resultText);
  const documentPaths = stringArray(body.documentPaths);
  const artifactIds = stringArray(body.artifactIds);
  if (!requestId || !rootTaskId || !runId || !requestText || !resultText || !documentPaths || !artifactIds || typeof body.isOverviewOpen !== 'boolean') return null;
  if (!('previewArtifactId' in body)) return null;
  let previewArtifactId: string | null = null;
  if (body.previewArtifactId !== null) {
    previewArtifactId = identifier(body.previewArtifactId);
    if (!previewArtifactId) return null;
  }
  return { requestId, rootTaskId, runId, requestText, resultText, documentPaths, artifactIds, previewArtifactId, isOverviewOpen: body.isOverviewOpen };
}

/** `persistValidationRunFocusEvidence`: only the run-history fixture's own detached window, and only in a validation session. */
export function recordValidationRunFocus(sessionRoot: string | null, windowRootTaskId: string | undefined, body: Record<string, unknown>, now: Date = new Date()): boolean {
  if (!sessionRoot || windowRootTaskId !== VALIDATION_RUN_HISTORY_ROOT) return false;
  const state = parseValidationRunFocusState(body);
  if (!state || state.rootTaskId !== windowRootTaskId) return false;
  const evidence = {
    artifactIds: state.artifactIds,
    documentPaths: state.documentPaths,
    isOverviewOpen: state.isOverviewOpen,
    observedAt: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    ...(state.previewArtifactId !== null ? { previewArtifactId: state.previewArtifactId } : {}),
    requestId: state.requestId,
    requestText: state.requestText,
    resultText: state.resultText,
    rootTaskId: state.rootTaskId,
    runId: state.runId,
    schemaVersion: 1,
  };
  const evidencePath = path.join(sessionRoot, RUN_FOCUS_EVIDENCE_FILENAME);
  try {
    fs.writeFileSync(`${evidencePath}.tmp`, JSON.stringify(evidence));
    fs.renameSync(`${evidencePath}.tmp`, evidencePath);
  } catch (error) {
    // eslint-disable-next-line no-console
    console.warn(`[AgentTaskResult] Failed to persist validation run-focus evidence: ${error instanceof Error ? error.message : String(error)}`);
  }
  return true;
}

/** `DetachedAgentTaskWindowManager.requestValidationRunState` and `focusValidationRun`: the fixture's detached window reports the run it shows, or focuses one run first. */
export function sendValidationRunRequest(windowManager: WindowManager, detachedWindowId: string | undefined, runId?: string): void {
  if (!detachedWindowId) return;
  const requestId = randomUUID().toUpperCase();
  if (runId) windowManager.callWhenReady(detachedWindowId, 'window.basilAgentTask.onFocusValidationRun', [{ requestId, runId }]);
  else windowManager.callWhenReady(detachedWindowId, 'window.basilAgentTask.onRequestValidationRunState', [requestId]);
}

/** `AgentTaskResultWidgetController.requestValidationManagedHistoryRestore`: the shared standalone result window, when it exists. */
export function requestValidationManagedHistoryRestore(windowManager: WindowManager): void {
  if (!windowManager.getRecord(STANDALONE_RESULT_WINDOW)) return;
  windowManager.callWhenReady(STANDALONE_RESULT_WINDOW, 'window.basilAgentTask.onRestoreValidationManagedHistory', [randomUUID().toUpperCase()]);
}

/** `AgentTaskResultWidgetController.dismissShared()`. */
export function dismissSharedResultWindow(windowManager: WindowManager): void {
  if (windowManager.getRecord(STANDALONE_RESULT_WINDOW)) windowManager.applyVerb(STANDALONE_RESULT_WINDOW, 'close');
}
