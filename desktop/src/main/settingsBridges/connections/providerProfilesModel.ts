import type { BackendApiClient } from '../../backend/backendApiClient';
import { errorMessage, type JsonRecord } from '../settingsPanelKit';
import { ConnectionDecodingError } from './connectionModels';

export const reason = (error: unknown) => errorMessage(error, 'The request failed.');

export interface WorkspaceGrant {
  id: string;
  canonicalWorkspaceRoot: string;
  status: string;
  workspaceLabel: string;
  description: string | null;
  routingHints: string[];
  revision: number;
}

export interface ProviderProfileSummary {
  id: string;
  displayName: string;
  status: string;
  capabilityState: string;
  description: string | null;
  routingHints: string[];
  revision: number;
  hasObservedCapabilities: boolean;
  activeWorkspaceGrants: WorkspaceGrant[];
  isStructurallyValid: boolean;
  validationError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderProfileConfiguration extends ProviderProfileSummary {
  launchArgv: string[];
  environmentAllowlist: string[];
  authenticationMethodId: string | null;
}

export interface ProviderProfileConfigurationRequest {
  displayName: string;
  launchArgv: string[];
  environmentAllowlist: string[];
  authenticationMethodId: string | null;
  description: string | null;
  routingHints: string[];
}

function rec(value: unknown, what: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ConnectionDecodingError(what);
  return value as JsonRecord;
}

function field<T>(raw: JsonRecord, key: string, check: (value: unknown) => boolean, optional = false): T {
  const value = raw[key];
  if (optional && (value === undefined || value === null)) return null as T;
  if (!check(value)) throw new ConnectionDecodingError(key);
  return value as T;
}

const isStr = (value: unknown) => typeof value === 'string';
const isInt = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
const isBool = (value: unknown) => typeof value === 'boolean';
const isStrList = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === 'string');

export function parseWorkspaceGrant(value: unknown): WorkspaceGrant {
  const raw = rec(value, 'workspace grant');
  return {
    id: field(raw, 'id', isStr),
    canonicalWorkspaceRoot: field(raw, 'canonical_workspace_root', isStr),
    status: field(raw, 'status', isStr),
    workspaceLabel: field(raw, 'workspace_label', isStr),
    description: field(raw, 'description', isStr, true),
    routingHints: field(raw, 'routing_hints', isStrList),
    revision: field(raw, 'revision', isInt),
  };
}

export function parseProviderProfileSummary(value: unknown): ProviderProfileSummary {
  const raw = rec(value, 'provider profile');
  const grants = raw.active_workspace_grants;
  if (!Array.isArray(grants)) throw new ConnectionDecodingError('active_workspace_grants');
  return {
    id: field(raw, 'id', isStr),
    displayName: field(raw, 'display_name', isStr),
    status: field(raw, 'status', isStr),
    capabilityState: field(raw, 'capability_state', isStr),
    description: field(raw, 'description', isStr, true),
    routingHints: field(raw, 'routing_hints', isStrList),
    revision: field(raw, 'revision', isInt),
    hasObservedCapabilities: field(raw, 'has_observed_capabilities', isBool),
    activeWorkspaceGrants: grants.map(parseWorkspaceGrant),
    isStructurallyValid: field(raw, 'is_structurally_valid', isBool),
    validationError: field(raw, 'validation_error', isStr, true),
    createdAt: field(raw, 'created_at', isStr),
    updatedAt: field(raw, 'updated_at', isStr),
  };
}

export function parseProviderProfileConfiguration(value: unknown): ProviderProfileConfiguration {
  const raw = rec(value, 'provider profile configuration');
  return {
    ...parseProviderProfileSummary(raw),
    launchArgv: field(raw, 'launch_argv', isStrList),
    environmentAllowlist: field(raw, 'environment_allowlist', isStrList),
    authenticationMethodId: field(raw, 'authentication_method_id', isStr, true),
  };
}

export function workspaceGrantPayload(grant: WorkspaceGrant): JsonRecord {
  return { ...grant };
}

export function providerProfileSummaryPayload(profile: ProviderProfileSummary): JsonRecord {
  return {
    id: profile.id,
    displayName: profile.displayName,
    status: profile.status,
    capabilityState: profile.capabilityState,
    description: profile.description,
    routingHints: profile.routingHints,
    revision: profile.revision,
    hasObservedCapabilities: profile.hasObservedCapabilities,
    activeWorkspaceGrants: profile.activeWorkspaceGrants.map(workspaceGrantPayload),
    isStructurallyValid: profile.isStructurallyValid,
    validationError: profile.validationError,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

export function providerProfileConfigurationPayload(configuration: ProviderProfileConfiguration): JsonRecord {
  return { ...providerProfileSummaryPayload(configuration), launchArgv: configuration.launchArgv, environmentAllowlist: configuration.environmentAllowlist, authenticationMethodId: configuration.authenticationMethodId };
}

function withOptional(body: JsonRecord, key: string, value: string | null): JsonRecord {
  if (value !== null) body[key] = value;
  return body;
}

function configurationBody(configuration: ProviderProfileConfigurationRequest): JsonRecord {
  const body: JsonRecord = { display_name: configuration.displayName, launch_argv: configuration.launchArgv, environment_allowlist: configuration.environmentAllowlist, routing_hints: configuration.routingHints };
  withOptional(body, 'authentication_method_id', configuration.authenticationMethodId);
  return withOptional(body, 'description', configuration.description);
}

/** Port of `ProviderProfilesViewModel`: the Provider Profiles sub-tab's state and registry mutations. */
export class ProviderProfilesModel {
  profiles: ProviderProfileSummary[] = [];
  isLoading = false;
  isMutating = false;
  errorMessage: string | null = null;
  statusMessage: string | null = null;

  constructor(private readonly api: BackendApiClient, private readonly changed: () => void) {}

  async loadProfiles(): Promise<void> {
    this.isLoading = true;
    this.changed();
    try {
      const response = rec(await this.api.getJson<unknown>('/settings/provider-profiles'), 'provider profiles');
      if (!Array.isArray(response.profiles)) throw new ConnectionDecodingError('profiles');
      this.profiles = response.profiles.map(parseProviderProfileSummary);
      this.errorMessage = null;
    } catch (error) {
      this.errorMessage = `Failed to load provider profiles: ${reason(error)}`;
    } finally {
      this.isLoading = false;
      this.changed();
    }
  }

  async loadProfileConfiguration(profile: ProviderProfileSummary): Promise<ProviderProfileConfiguration | null> {
    this.errorMessage = null;
    try {
      return parseProviderProfileConfiguration(await this.api.getJson<unknown>(`/settings/provider-profiles/${encodeURIComponent(profile.id)}`));
    } catch (error) {
      this.errorMessage = `Could not load ${profile.displayName}: ${reason(error)}`;
      return null;
    } finally {
      this.changed();
    }
  }

  createProfile(configuration: ProviderProfileConfigurationRequest): Promise<boolean> {
    return this.profileMutation('Provider profile added and left disabled.', async () => this.api.postJson<unknown>('/settings/provider-profiles', configurationBody(configuration)));
  }

  updateProfile(profile: ProviderProfileSummary, configuration: ProviderProfileConfigurationRequest): Promise<boolean> {
    return this.profileMutation(`Updated ${profile.displayName}.`, async () => this.api.putJson<unknown>(`/settings/provider-profiles/${encodeURIComponent(profile.id)}`, { expected_revision: profile.revision, ...configurationBody(configuration) }));
  }

  setProfileEnabled(profile: ProviderProfileSummary, enabled: boolean): Promise<boolean> {
    return this.profileMutation(enabled ? `${profile.displayName} is enabled.` : `${profile.displayName} is disabled.`, async () =>
      this.api.postJson<unknown>(`/settings/provider-profiles/${encodeURIComponent(profile.id)}/${enabled ? 'enable' : 'disable'}`, { expected_revision: profile.revision }),
    );
  }

  async removeProfile(profile: ProviderProfileSummary): Promise<boolean> {
    this.beginMutation();
    try {
      await this.api.deleteJson(`/settings/provider-profiles/${encodeURIComponent(profile.id)}?expected_revision=${profile.revision}`);
      await this.loadProfiles();
      this.statusMessage = `Removed ${profile.displayName}. Historical runs remain preserved.`;
      return true;
    } catch (error) {
      this.errorMessage = `Could not remove ${profile.displayName}: ${reason(error)}`;
      await this.loadProfilesKeepingError();
      return false;
    } finally {
      this.endMutation();
    }
  }

  createWorkspaceGrant(profile: ProviderProfileSummary, canonicalWorkspaceRoot: string, workspaceLabel: string, description: string | null, routingHints: string[]): Promise<boolean> {
    return this.inventoryMutation(`Authorized ${workspaceLabel} for ${profile.displayName}.`, async () => {
      const body = withOptional({ canonical_workspace_root: canonicalWorkspaceRoot, workspace_label: workspaceLabel, routing_hints: routingHints }, 'description', description);
      parseWorkspaceGrant(await this.api.postJson<unknown>(`/settings/provider-profiles/${encodeURIComponent(profile.id)}/workspace-grants`, body));
    });
  }

  updateWorkspaceGrant(profile: ProviderProfileSummary, grant: WorkspaceGrant, workspaceLabel: string, description: string | null, routingHints: string[]): Promise<boolean> {
    return this.inventoryMutation(`Updated ${grant.workspaceLabel}.`, async () => {
      const body = withOptional({ expected_revision: grant.revision, workspace_label: workspaceLabel, routing_hints: routingHints }, 'description', description);
      parseWorkspaceGrant(await this.api.putJson<unknown>(`/settings/provider-profiles/${encodeURIComponent(profile.id)}/workspace-grants/${encodeURIComponent(grant.id)}`, body));
    });
  }

  revokeWorkspaceGrant(profile: ProviderProfileSummary, grant: WorkspaceGrant): Promise<boolean> {
    return this.inventoryMutation(`Revoked ${grant.workspaceLabel}. No local files were deleted.`, async () => {
      await this.api.deleteJson(`/settings/provider-profiles/${encodeURIComponent(profile.id)}/workspace-grants/${encodeURIComponent(grant.id)}?expected_revision=${grant.revision}`);
    });
  }

  private async profileMutation(successMessage: string, operation: () => Promise<unknown>): Promise<boolean> {
    this.beginMutation();
    try {
      this.replaceProfile(parseProviderProfileConfiguration(await operation()));
      this.statusMessage = successMessage;
      return true;
    } catch (error) {
      this.errorMessage = `Provider profile update failed: ${reason(error)}`;
      await this.loadProfilesKeepingError();
      return false;
    } finally {
      this.endMutation();
    }
  }

  private async inventoryMutation(successMessage: string, operation: () => Promise<void>): Promise<boolean> {
    this.beginMutation();
    try {
      await operation();
      await this.loadProfiles();
      this.statusMessage = successMessage;
      return true;
    } catch (error) {
      this.errorMessage = `Workspace authorization update failed: ${reason(error)}`;
      await this.loadProfilesKeepingError();
      return false;
    } finally {
      this.endMutation();
    }
  }

  /** Reloads after a failed change without letting a successful reload clear the failure the page is about to be told. */
  private async loadProfilesKeepingError(): Promise<void> {
    const failure = this.errorMessage;
    await this.loadProfiles();
    this.errorMessage ??= failure;
  }

  private beginMutation(): void {
    this.isMutating = true;
    this.errorMessage = null;
    this.statusMessage = null;
    this.changed();
  }

  private endMutation(): void {
    this.isMutating = false;
    this.changed();
  }

  private replaceProfile(configuration: ProviderProfileConfiguration): void {
    const { launchArgv: _launchArgv, environmentAllowlist: _environmentAllowlist, authenticationMethodId: _authenticationMethodId, ...summary } = configuration;
    const index = this.profiles.findIndex((profile) => profile.id === summary.id);
    if (index >= 0) this.profiles[index] = summary;
    else this.profiles.push(summary);
  }
}
