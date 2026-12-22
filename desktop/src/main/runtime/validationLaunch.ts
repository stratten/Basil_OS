import fs from 'node:fs';
import type { MenuItemConstructorOptions } from 'electron';
import {
  dismissSharedResultWindow,
  requestValidationManagedHistoryRestore,
  sendValidationRunRequest,
  VALIDATION_LOCAL_PREVIEW_TASK,
  VALIDATION_MANAGED_HISTORY_TASK,
  VALIDATION_RUN_HISTORY_MIDDLE,
  VALIDATION_RUN_HISTORY_NEWEST,
  VALIDATION_RUN_HISTORY_ROOT,
} from '../agentTaskResult/agentTaskValidation';
import type { LoginKeychainAccess } from '../auth/credentialVault';
import type { WindowManager } from '../windows/windowManager';
import type { RuntimeProfile, ValidationSessionManifest } from './runtimeProfile';

/** The Validation menu's view of the hosts it drives; each is read when an item is chosen, so the menu can be built before they exist. */
export interface ValidationMenuDeps {
  sessionRoot: string;
  windowManager: WindowManager;
  openSettings(): void;
  openBoard(): void;
  agentTasks(): {
    showStandaloneHistory(): void;
    showExistingAgentTask(agentTaskId: string): void;
    openDetached(rootTaskId: string): void;
    closeDetached(rootTaskId: string): void;
    detachedWindowIdFor(rootTaskId: string): string | undefined;
  } | null;
  localWebPreview(): {
    openValidationStaticFixture(): void;
    submitValidationHTMLFeedback(): void;
    openValidationLocalServerFixture(): void;
    submitValidationLocalServerFeedback(): void;
    closeMostRecentValidationWindow(): void;
  } | null;
  revealInFinder(fullPath: string): void;
}

/** Port of `AppDelegate.validationMenuItem()`: the fixtures an accessibility-driven validation suite opens by menu, in Swift's order and wording. */
export function validationMenu(deps: ValidationMenuDeps): MenuItemConstructorOptions {
  const focusRun = (runId?: string) => sendValidationRunRequest(deps.windowManager, deps.agentTasks()?.detachedWindowIdFor(VALIDATION_RUN_HISTORY_ROOT), runId);
  const item = (label: string, click: () => void): MenuItemConstructorOptions => ({ label, click: () => click() });
  return {
    label: 'Validation',
    submenu: [
      item('Open Settings', () => deps.openSettings()),
      { type: 'separator' },
      item('Open Fixture Workspace', () => deps.openBoard()),
      item('Open Agent-Task Fixtures', () => deps.agentTasks()?.showStandaloneHistory()),
      item('Open Multi-Run Agent-Task Fixture', () => deps.agentTasks()?.openDetached(VALIDATION_RUN_HISTORY_ROOT)),
      item('Close Multi-Run Agent-Task Fixture', () => deps.agentTasks()?.closeDetached(VALIDATION_RUN_HISTORY_ROOT)),
      item('Assert Multi-Run Initial Focus', () => focusRun()),
      item('Focus Multi-Run Root', () => focusRun(VALIDATION_RUN_HISTORY_ROOT)),
      item('Focus Multi-Run Middle', () => focusRun(VALIDATION_RUN_HISTORY_MIDDLE)),
      item('Focus Multi-Run Newest', () => focusRun(VALIDATION_RUN_HISTORY_NEWEST)),
      item('Open HTML Preview Fixture', () => deps.localWebPreview()?.openValidationStaticFixture()),
      item('Submit HTML Preview Feedback Fixture', () => deps.localWebPreview()?.submitValidationHTMLFeedback()),
      item('Open Local Server Preview Fixture', () => deps.localWebPreview()?.openValidationLocalServerFixture()),
      // Only the shared result window draws the approval overlay, so a forced live approval prompt has a real Approve/Deny control here. "Close Managed History Fixture" closes it again.
      item('Open Local Server Preview Task Fixture', () => deps.agentTasks()?.showExistingAgentTask(VALIDATION_LOCAL_PREVIEW_TASK)),
      item('Submit Local Server Preview Feedback Fixture', () => deps.localWebPreview()?.submitValidationLocalServerFeedback()),
      item('Close Local Preview Window', () => deps.localWebPreview()?.closeMostRecentValidationWindow()),
      item('Open Managed History Fixture', () => deps.agentTasks()?.showExistingAgentTask(VALIDATION_MANAGED_HISTORY_TASK)),
      item('Close Managed History Fixture', () => dismissSharedResultWindow(deps.windowManager)),
      item('Restore Managed History Fixture', () => requestValidationManagedHistoryRestore(deps.windowManager)),
      { type: 'separator' },
      item('Reveal Validation Session Folder', () => deps.revealInFinder(deps.sessionRoot)),
    ],
  };
}

/** `publishValidationProbe(backendAvailable:)`: the file the validation script reads to see that this launch is up. */
export function publishValidationProbe(manifest: ValidationSessionManifest, backendAvailable: boolean, now: Date = new Date(), pid: number = process.pid): void {
  const payload = {
    application: 'Basil Validation',
    backendAvailable,
    processIdentifier: pid,
    sessionID: manifest.sessionID,
    updatedAt: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
  };
  const temporaryPath = `${manifest.probePath}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(payload));
    fs.renameSync(temporaryPath, manifest.probePath);
  } catch {
    // Swift's `try? data.write` leaves a failed probe unwritten as well.
  }
}

/** `BasilRuntimeProfile.credentialKey` applied to every Keychain item, so a validation session never reads or writes the owner's real credentials. */
export function namespacedKeychain(access: LoginKeychainAccess, profile: RuntimeProfile): LoginKeychainAccess {
  if (!profile.isValidation) return access;
  const remove = access.delete;
  return {
    read: (key) => access.read(profile.credentialKey(key)),
    write: (key, value) => access.write(profile.credentialKey(key), value),
    ...(remove ? { delete: (key: string) => remove(profile.credentialKey(key)) } : {}),
  };
}
