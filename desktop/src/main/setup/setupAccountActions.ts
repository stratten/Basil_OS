import type { AuthService } from '../auth/authService';
import { PAYMENT_SETUP_URL } from '../auth/authClient';
import type { BackendApiClient } from '../backend/backendApiClient';
import { parseAuthorizationUrl, parseDeviceFlowPoll, parseDeviceFlowStart } from '../settingsBridges/connections/connectionModels';
import { errorMessage } from '../settingsBridges/settingsPanelKit';

export interface SetupActionResult {
  status: 'executed' | 'failed';
  message: string;
  resultPayload?: Record<string, unknown>;
}

const executed = (message: string, resultPayload?: Record<string, unknown>): SetupActionResult => ({ status: 'executed', message, ...(resultPayload ? { resultPayload } : {}) });
const failed = (message: string): SetupActionResult => ({ status: 'failed', message });

export const MINIMUM_PASSWORD_LENGTH = 8;

/** `SetupAccountCredentialValidation.loginError`: the rules Settings, Account applies before it contacts the auth service. */
export function loginError(email: string, password: string): string | null {
  const trimmed = email.trim();
  if (!trimmed || !trimmed.includes('@')) return 'Enter the email address for your Basil account.';
  if (!password) return 'Enter your password.';
  return null;
}

/** `SetupAccountCredentialValidation.signupError`. Swift counts characters, so the length is counted by code point. */
export function signupError(email: string, password: string, confirmPassword: string): string | null {
  const login = loginError(email, password);
  if (login) return login;
  if ([...password].length < MINIMUM_PASSWORD_LENGTH) return `Password must be at least ${MINIMUM_PASSWORD_LENGTH} characters.`;
  if (password !== confirmPassword) return 'Passwords don’t match.';
  return null;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export interface SetupAccountDeps {
  auth: AuthService;
  openExternal(url: string): Promise<void>;
}

/** Native half of the Basil Cloud sign-in, sign-up, and payment prompts in the setup flow's model-access step. */
export class SetupAccountActions {
  constructor(private readonly deps: SetupAccountDeps) {}

  private accountState(): Record<string, unknown> {
    return { isAuthenticated: this.deps.auth.isAuthenticated, hasPaymentMethod: this.deps.auth.hasPaymentMethod };
  }

  async login(payload: Record<string, unknown>): Promise<SetupActionResult> {
    const email = text(payload.email).trim();
    const password = text(payload.password);
    const invalid = loginError(email, password);
    if (invalid) return failed(invalid);
    try {
      await this.deps.auth.login(email, password);
      return executed('Signed in.', this.accountState());
    } catch (error) {
      return failed(errorMessage(error, 'Sign-in failed.'));
    }
  }

  async signup(payload: Record<string, unknown>): Promise<SetupActionResult> {
    const email = text(payload.email).trim();
    const password = text(payload.password);
    const invalid = signupError(email, password, text(payload.confirmPassword));
    if (invalid) return failed(invalid);
    try {
      await this.deps.auth.register(email, password);
      return executed('Account created.', this.accountState());
    } catch (error) {
      return failed(errorMessage(error, 'Sign-up failed.'));
    }
  }

  /** The browser returns through `basil://auth/callback`, which the app completes; this result only confirms the browser opened. */
  async googleSignIn(): Promise<SetupActionResult> {
    try {
      await this.deps.openExternal(await this.deps.auth.getGoogleAuthUrl());
      return executed('Finish signing in with Google in your browser, then come back here.');
    } catch {
      return failed('I couldn’t start Google sign-in.');
    }
  }

  async openPaymentSetup(): Promise<SetupActionResult> {
    await this.deps.openExternal(PAYMENT_SETUP_URL);
    return executed('Opened the payment page in your browser.', { url: PAYMENT_SETUP_URL });
  }

  async refresh(): Promise<SetupActionResult> {
    await this.deps.auth.ensureSession();
    if (!this.deps.auth.isAuthenticated) return executed('Not signed in yet.', this.accountState());
    try {
      await this.deps.auth.refreshUserData();
      return executed('Account refreshed.', this.accountState());
    } catch (error) {
      return failed(errorMessage(error, 'Could not refresh your account.'));
    }
  }
}

const SIGN_IN_TIMEOUT_MS = 120_000;

export interface SetupConnectionDeps {
  api: Pick<BackendApiClient, 'postJson' | 'getJson'>;
  openExternal(url: string): Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

/** `startConnectionAuth`: GitHub uses the device flow and keeps polling after the page has its answer; Slack and other servers open the provider's sign-in, which returns through `basil://mcp/...`. */
export async function startSetupConnectionAuth(payload: Record<string, unknown>, deps: SetupConnectionDeps): Promise<SetupActionResult> {
  const serverUrl = typeof payload.serverUrl === 'string' ? payload.serverUrl : null;
  const friendlyName = typeof payload.friendlyName === 'string' ? payload.friendlyName : null;
  if (serverUrl === null || friendlyName === null) return failed('I couldn\'t start that connection — some required details were missing.');
  const body = { server_url: serverUrl, friendly_name: friendlyName };
  const connectorId = typeof payload.connectorId === 'string' ? payload.connectorId : null;
  try {
    if (connectorId === 'github') {
      const flow = parseDeviceFlowStart(await deps.api.postJson<unknown>('/settings/connections/github/start_device_flow', body, SIGN_IN_TIMEOUT_MS));
      if (isUrl(flow.verificationUri)) await deps.openExternal(flow.verificationUri);
      void pollGitHubDeviceFlow(flow.deviceCode, flow.interval, deps);
      return executed('I opened the GitHub authorization in your browser.', { connectorId: 'github' });
    }
    if (connectorId === 'slack') {
      const url = parseAuthorizationUrl(await deps.api.postJson<unknown>('/settings/connections/slack/start_oauth', body, SIGN_IN_TIMEOUT_MS));
      if (!isUrl(url)) return failed('Slack returned an invalid authorization URL.');
      await deps.openExternal(url);
      return executed('I opened the Slack authorization in your browser.', { connectorId: 'slack', serverUrl });
    }
    const url = parseAuthorizationUrl(await deps.api.postJson<unknown>('/settings/connections/start_oauth', body, SIGN_IN_TIMEOUT_MS));
    await deps.openExternal(url);
    return executed('I opened that connection\'s authorization in your browser.', { serverUrl });
  } catch (error) {
    return failed(`I couldn't start that connection: ${errorMessage(error, 'unknown error')}`);
  }
}

/** Polls until GitHub answers; an approved connection then fetches its tools, as Swift's `pollGitHubDeviceFlow` does. */
export async function pollGitHubDeviceFlow(deviceCode: string, initialInterval: number, deps: SetupConnectionDeps): Promise<void> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let interval = Math.max(initialInterval, 5);
  for (;;) {
    await sleep(interval * 1000);
    let response;
    try {
      response = parseDeviceFlowPoll(await deps.api.postJson<unknown>('/settings/connections/github/poll_device_flow', { device_code: deviceCode }, SIGN_IN_TIMEOUT_MS));
    } catch {
      return;
    }
    if (response.status === 'pending') {
      interval = Math.max(response.interval ?? interval, 5);
      continue;
    }
    if (response.status === 'ok' && response.connection) {
      await deps.api.getJson<unknown>(`/settings/connections/${encodeURIComponent(response.connection.id)}/tools`).catch(() => undefined);
    }
    return;
  }
}

function isUrl(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

export interface SetupPdfDeps {
  chooseSavePath(suggestedFilename: string): Promise<string | null>;
  writeFileAtomically(filePath: string, data: Buffer): Promise<void>;
}

/** `saveSetupReferencePdf`: the page renders the PDF and the host asks where to keep it. */
export async function saveSetupReferencePdf(payload: Record<string, unknown>, deps: SetupPdfDeps): Promise<SetupActionResult> {
  const base64Pdf = typeof payload.base64Pdf === 'string' ? payload.base64Pdf : '';
  const data = decodeBase64(base64Pdf);
  if (!data) return failed("I couldn't prepare that setup reference PDF.");
  const suggested = typeof payload.suggestedFilename === 'string' ? payload.suggestedFilename.trim() : '';
  const filePath = await deps.chooseSavePath(suggested || 'Basil Setup Reference.pdf');
  if (!filePath) return executed('Save canceled.', { saved: false });
  try {
    await deps.writeFileAtomically(filePath, data);
    return executed('PDF saved.', { saved: true, path: filePath });
  } catch (error) {
    return failed(`I couldn't save that PDF: ${errorMessage(error, 'unknown error')}`);
  }
}

/** Foundation's `Data(base64Encoded:)` rejects anything that is not strict base64, so this does too. */
export function decodeBase64(value: string): Buffer | null {
  if (!value || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  return Buffer.from(value, 'base64');
}
