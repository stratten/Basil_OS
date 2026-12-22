import { requestConfirmingExecutionApprovalRisk, type RiskConfirmationPrompt } from '../agentTaskResult/executionApprovalRisk';
import { asArray, asRecord, errorMessage, logMalformed, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilPermissionsCommandSecurityBridge';
const SETTINGS_PATH = '/api/v1/agent-tasks/approval/settings';
const WHITELIST_PATH = '/api/v1/agent-tasks/whitelist';
const APPROVAL_MODES = new Set(['always_approve', 'whitelist_only', 'always_prompt']);
const TIMEOUT_BEHAVIORS = new Set(['wait_forever', 'deny_on_timeout', 'retry_alternative']);
const PATTERN_TYPES = new Set(['exact', 'prefix', 'regex']);
const unreadable = () => new Error('Basil returned command approval data that could not be read.');

/** `ExecutionApprovalSettings` in the page's shape. */
export interface ApprovalSettings {
  approvalMode: string;
  showFullCommandInPrompt: boolean;
  rememberChoiceOption: boolean;
  autoApproveReadOnly: boolean;
  modelJudgesCommandSafety: boolean;
  blockDangerousPatterns: boolean;
  whitelistedCount: number;
  safeExecutionMode: boolean;
  approvalTimeoutSeconds: number;
  timeoutBehavior: string;
  approvalPresentation: string;
}

export interface WhitelistPatternRow {
  id: string;
  pattern: string;
  patternType: string;
  description: string;
  addedDate: string | null;
  lastUsed: string | null;
  useCount: number;
  riskLevel: string;
}

const optionalBool = (value: unknown, fallback: boolean): boolean | undefined => (value === undefined || value === null ? fallback : typeof value === 'boolean' ? value : undefined);

/** Decodes like `ExecutionApprovalSettings.init(from:)`: the first six fields are required and the rest fall back to Swift's defaults. */
export function parseApprovalSettings(raw: unknown): ApprovalSettings {
  const s = asRecord(raw);
  const modelJudges = optionalBool(s.model_judges_command_safety, false);
  const safeExecution = optionalBool(s.safe_execution_mode, false);
  const timeout = s.approval_timeout_seconds ?? 120;
  const behavior = s.timeout_behavior ?? 'wait_forever';
  const presentation = s.approval_presentation ?? 'popup';
  if (
    typeof s.approval_mode !== 'string' || !APPROVAL_MODES.has(s.approval_mode) ||
    typeof s.show_full_command_in_prompt !== 'boolean' ||
    typeof s.remember_choice_option !== 'boolean' ||
    typeof s.auto_approve_read_only !== 'boolean' ||
    typeof s.block_dangerous_patterns !== 'boolean' ||
    !Number.isInteger(s.whitelisted_count) ||
    modelJudges === undefined || safeExecution === undefined ||
    !Number.isInteger(timeout) ||
    typeof behavior !== 'string' || !TIMEOUT_BEHAVIORS.has(behavior) ||
    typeof presentation !== 'string'
  ) {
    throw unreadable();
  }
  return {
    approvalMode: s.approval_mode,
    showFullCommandInPrompt: s.show_full_command_in_prompt,
    rememberChoiceOption: s.remember_choice_option,
    autoApproveReadOnly: s.auto_approve_read_only,
    modelJudgesCommandSafety: modelJudges,
    blockDangerousPatterns: s.block_dangerous_patterns,
    whitelistedCount: s.whitelisted_count as number,
    safeExecutionMode: safeExecution,
    approvalTimeoutSeconds: timeout as number,
    timeoutBehavior: behavior,
    approvalPresentation: presentation,
  };
}

/** An ISO 8601 date re-emitted the way `ISO8601DateFormatter` writes it, without fractional seconds. */
function isoDate(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw unreadable();
  const time = Date.parse(value);
  if (Number.isNaN(time)) throw unreadable();
  return new Date(time).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function parseWhitelistPattern(raw: unknown): WhitelistPatternRow {
  const p = asRecord(raw);
  if (typeof p.id !== 'string' || typeof p.pattern !== 'string' || typeof p.pattern_type !== 'string' || typeof p.description !== 'string' || !Number.isInteger(p.use_count) || typeof p.risk_level !== 'string') throw unreadable();
  return { id: p.id, pattern: p.pattern, patternType: p.pattern_type, description: p.description, addedDate: isoDate(p.added_date), lastUsed: isoDate(p.last_used), useCount: p.use_count as number, riskLevel: p.risk_level };
}

/** `PermissionsCommandSecurityPatch`: every field optional; a fractional timeout makes the whole patch malformed. */
export interface ApprovalPatch {
  approvalMode?: string;
  safeExecutionMode?: boolean;
  autoApproveReadOnly?: boolean;
  modelJudgesCommandSafety?: boolean;
  blockDangerousPatterns?: boolean;
  approvalTimeoutSeconds?: number;
  timeoutBehavior?: string;
  approvalPresentation?: string;
}

export function parseApprovalPatch(raw: unknown): ApprovalPatch | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as JsonRecord;
  const patch: ApprovalPatch = {};
  if (typeof p.approvalMode === 'string') patch.approvalMode = p.approvalMode;
  for (const key of ['safeExecutionMode', 'autoApproveReadOnly', 'modelJudgesCommandSafety', 'blockDangerousPatterns'] as const) {
    if (typeof p[key] === 'boolean') patch[key] = p[key] as boolean;
  }
  if (typeof p.approvalTimeoutSeconds === 'number') {
    if (!Number.isInteger(p.approvalTimeoutSeconds)) return null;
    patch.approvalTimeoutSeconds = p.approvalTimeoutSeconds;
  }
  if (typeof p.timeoutBehavior === 'string') patch.timeoutBehavior = p.timeoutBehavior;
  if (typeof p.approvalPresentation === 'string') patch.approvalPresentation = p.approvalPresentation;
  return patch;
}

export function approvalPatchValidationError(patch: ApprovalPatch): string | null {
  if (Object.keys(patch).length === 0) return 'Choose a command approval setting to update.';
  if (patch.approvalMode !== undefined && !APPROVAL_MODES.has(patch.approvalMode)) return 'Unrecognized approval mode.';
  if (patch.timeoutBehavior !== undefined && !TIMEOUT_BEHAVIORS.has(patch.timeoutBehavior)) return 'Unrecognized timeout behavior.';
  if (patch.approvalPresentation !== undefined && !['popup', 'inline'].includes(patch.approvalPresentation)) return 'Unrecognized approval presentation.';
  const seconds = patch.approvalTimeoutSeconds;
  if (seconds !== undefined && (seconds < 30 || seconds > 600 || seconds % 30 !== 0)) return 'Approval timeout must be between 30 and 600 seconds in 30-second increments.';
  return null;
}

/** `UpdateApprovalSettingsRequest`'s snake_case body, omitting fields the patch leaves alone. */
export function approvalPatchBody(patch: ApprovalPatch): JsonRecord {
  const keys: Record<keyof ApprovalPatch, string> = {
    approvalMode: 'approval_mode',
    safeExecutionMode: 'safe_execution_mode',
    autoApproveReadOnly: 'auto_approve_read_only',
    modelJudgesCommandSafety: 'model_judges_command_safety',
    blockDangerousPatterns: 'block_dangerous_patterns',
    approvalTimeoutSeconds: 'approval_timeout_seconds',
    timeoutBehavior: 'timeout_behavior',
    approvalPresentation: 'approval_presentation',
  };
  const body: JsonRecord = {};
  for (const [field, key] of Object.entries(keys) as Array<[keyof ApprovalPatch, string]>) {
    if (patch[field] !== undefined) body[key] = patch[field];
  }
  return body;
}

function patchApplied(patch: ApprovalPatch, settings: ApprovalSettings | null): boolean {
  if (!settings) return false;
  return (Object.keys(patch) as Array<keyof ApprovalPatch>).every((field) => settings[field] === patch[field]);
}

/** The user's pattern is compiled only to check that it is a valid regular expression before the backend stores it. */
export function whitelistValidationError(pattern: string, patternType: string): string | null {
  if (!pattern.trim()) return 'Pattern cannot be empty.';
  if (!PATTERN_TYPES.has(patternType)) return 'Unrecognized pattern type.';
  if (patternType === 'regex') {
    try {
      new RegExp(pattern);
    } catch (error) {
      return `Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return null;
}

export interface CommandSecurityPanelDeps extends SettingsPanelDeps {
  confirmDestructive: (title: string, message: string, confirmLabel: string) => Promise<boolean>;
}

/** Port of `SettingsShellWindowController+PermissionsCommandSecuritySettings` and `PermissionsSettingsViewModel`. */
export class CommandSecuritySettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  private windowId: string | null = null;
  private settings: ApprovalSettings | null = null;
  private patterns: WhitelistPatternRow[] = [];
  private isLoading = false;
  private error: string | null = null;
  private loadGeneration = 0;

  constructor(private readonly deps: CommandSecurityPanelDeps) {}

  private readonly confirmRisk = (prompt: RiskConfirmationPrompt) => this.deps.confirmDestructive(prompt.title, prompt.message, 'Allow');

  private stateEvent(type: 'init' | 'snapshot'): JsonRecord {
    return {
      type,
      ...(type === 'init' ? { protocolVersion: 1 } : {}),
      isLoading: this.isLoading,
      error: this.error,
      approvalSettings: this.settings,
      whitelistPatterns: this.patterns,
    };
  }

  private send(event: JsonRecord): void {
    if (this.windowId) this.deps.emit(this.windowId, BRIDGE, event);
  }

  private result(requestId: string, status: 'success' | 'error' | 'canceled', message?: string | null): void {
    this.send({ type: 'intentResult', requestId, status, ...(message ? { message } : {}) });
  }

  /** `loadApprovalData`. */
  private async loadApprovalData(): Promise<void> {
    this.isLoading = true;
    this.error = null;
    try {
      const settings = parseApprovalSettings(await this.deps.api.getJson<unknown>(SETTINGS_PATH));
      const response = asRecord(await this.deps.api.getJson<unknown>(WHITELIST_PATH));
      if (!Array.isArray(response.patterns) || !Number.isInteger(response.total_count)) throw unreadable();
      const patterns = asArray(response.patterns).map(parseWhitelistPattern);
      this.settings = { ...settings, whitelistedCount: patterns.length };
      this.patterns = patterns;
    } catch (error) {
      this.settings = null;
      this.patterns = [];
      this.error = `Failed to load command approval settings: ${errorMessage(error, 'The request failed.')}`;
    }
    this.isLoading = false;
  }

  /** `refreshWhitelist`: failures keep the list the action already updated. */
  private async refreshWhitelist(): Promise<void> {
    try {
      const response = asRecord(await this.deps.api.getJson<unknown>(WHITELIST_PATH));
      if (!Array.isArray(response.patterns) || !Number.isInteger(response.total_count)) return;
      this.patterns = asArray(response.patterns).map(parseWhitelistPattern);
      if (this.settings) this.settings = { ...this.settings, whitelistedCount: response.total_count as number };
    } catch {
      // Swift logs and keeps the current list.
    }
  }

  async handleReady(windowId: string): Promise<void> {
    this.windowId = windowId;
    this.loadGeneration += 1;
    const generation = this.loadGeneration;
    await this.loadApprovalData();
    if (generation !== this.loadGeneration) return;
    if (this.error) {
      this.send({ type: 'loadError', message: this.error });
      return;
    }
    this.send(this.stateEvent('init'));
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    this.windowId = windowId;
    const type = str(body.type);
    const requestId = requestIdOf(body);
    switch (type) {
      case 'requestUpdateApprovalSetting': {
        const patch = parseApprovalPatch(body.patch);
        if (!requestId || !patch) return logMalformed('PERMISSIONS_COMMAND_SECURITY', type);
        return this.applyPatch(requestId, patch);
      }
      case 'requestAddWhitelistPattern':
        if (!requestId || typeof body.pattern !== 'string' || typeof body.patternType !== 'string') return logMalformed('PERMISSIONS_COMMAND_SECURITY', type);
        return this.savePattern(requestId, null, body.pattern, body.patternType, typeof body.description === 'string' ? body.description : '');
      case 'requestUpdateWhitelistPattern':
        if (!requestId || typeof body.id !== 'string' || typeof body.pattern !== 'string' || typeof body.patternType !== 'string') return logMalformed('PERMISSIONS_COMMAND_SECURITY', type);
        return this.savePattern(requestId, body.id, body.pattern, body.patternType, typeof body.description === 'string' ? body.description : '');
      case 'requestDeleteWhitelistPattern':
        if (!requestId || typeof body.id !== 'string') return logMalformed('PERMISSIONS_COMMAND_SECURITY', type);
        return this.deletePattern(requestId, body.id);
      default:
        logMalformed('PERMISSIONS_COMMAND_SECURITY', type || 'unknown');
    }
  }

  private async finishAction(requestId: string, succeeded: boolean, actionError: string | null, fallback: string): Promise<void> {
    await this.loadApprovalData();
    this.send(this.stateEvent('snapshot'));
    this.result(requestId, succeeded ? 'success' : 'error', succeeded ? null : actionError ?? fallback);
  }

  private async applyPatch(requestId: string, patch: ApprovalPatch): Promise<void> {
    const validationError = approvalPatchValidationError(patch);
    if (validationError) {
      this.send(this.stateEvent('snapshot'));
      return this.result(requestId, 'error', validationError);
    }
    this.loadGeneration += 1;
    let actionError: string | null = null;
    try {
      this.settings = parseApprovalSettings(await requestConfirmingExecutionApprovalRisk(this.deps.api, 'POST', SETTINGS_PATH, approvalPatchBody(patch), this.confirmRisk));
    } catch (error) {
      actionError = `Failed to update command approval settings: ${errorMessage(error, 'The request failed.')}`;
    }
    await this.finishAction(requestId, actionError === null && patchApplied(patch, this.settings), actionError, 'Failed to update the command approval setting.');
  }

  private async savePattern(requestId: string, id: string | null, pattern: string, patternType: string, description: string): Promise<void> {
    const validationError = whitelistValidationError(pattern, patternType);
    if (validationError) return this.result(requestId, 'error', validationError);
    this.loadGeneration += 1;
    let actionError: string | null = null;
    try {
      const saved = id === null
        ? await requestConfirmingExecutionApprovalRisk(this.deps.api, 'POST', WHITELIST_PATH, { pattern, pattern_type: patternType, description, risk_level: 'low' }, this.confirmRisk)
        : await requestConfirmingExecutionApprovalRisk(this.deps.api, 'PUT', `${WHITELIST_PATH}/${encodeURIComponent(id)}`, { pattern, pattern_type: patternType, description }, this.confirmRisk);
      const row = parseWhitelistPattern(saved);
      if (id === null) this.patterns = [...this.patterns, row];
      else this.patterns = this.patterns.map((existing) => (existing.id === id ? row : existing));
      await this.refreshWhitelist();
    } catch (error) {
      actionError = `Failed to ${id === null ? 'add' : 'update'} whitelist pattern: ${errorMessage(error, 'The request failed.')}`;
    }
    const succeeded = actionError === null && this.patterns.some((p) => (id === null || p.id === id) && p.pattern === pattern && p.patternType === patternType && p.description === description);
    await this.finishAction(requestId, succeeded, actionError, id === null ? 'Failed to add the whitelist pattern.' : 'Failed to update the whitelist pattern.');
  }

  private async deletePattern(requestId: string, id: string): Promise<void> {
    const confirmed = await this.deps.confirmDestructive('Remove Whitelisted Command?', 'This command pattern will no longer be auto-approved. You can re-add it later if needed.', 'Remove');
    if (!confirmed) return this.result(requestId, 'canceled');
    this.loadGeneration += 1;
    let actionError: string | null = null;
    try {
      await this.deps.api.deleteJson(`${WHITELIST_PATH}/${encodeURIComponent(id)}`);
      this.patterns = this.patterns.filter((p) => p.id !== id);
      await this.refreshWhitelist();
    } catch (error) {
      actionError = `Failed to remove whitelist pattern: ${errorMessage(error, 'The request failed.')}`;
    }
    await this.finishAction(requestId, actionError === null && !this.patterns.some((p) => p.id === id), actionError, 'Failed to remove the whitelist pattern.');
  }
}
