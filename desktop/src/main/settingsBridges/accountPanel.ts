import { PAYMENT_SETUP_URL, type ModelUsage } from '../auth/authClient';
import { isBasilCloudAlias, parseApiKeyPreference, type ApiKeyPreference, type AuthService } from '../auth/authService';
import { logMalformed, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilAccountSettingsBridge';
const AUTH_CHANGE_DEBOUNCE_MS = 100;
const SNAPSHOT_DEBOUNCE_MS = 150;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `DateFormatter` "MMM d" in UTC: the backend sends billing periods as UTC calendar dates. */
export function formatUsagePeriod(start: Date, end: Date): string {
  const format = (date: Date) => `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
  return `${format(start)} - ${format(end)}`;
}

export function formatTokenTotal(total: number): string {
  if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(1)}M`;
  if (total >= 1000) return `${(total / 1000).toFixed(1)}K`;
  return String(total);
}

export function formatCardBrand(brand: string): string {
  return brand.slice(0, 1).toUpperCase() + brand.slice(1).toLowerCase();
}

/** Port of `AccountSettingsViewModel`'s state; auth state loads lazily because reading it reads the Keychain. */
export interface AccountViewState {
  hasLoadedAuthState: boolean;
  isAuthenticated: boolean;
  userEmail: string;
  subscriptionStatus: string;
  hasPaymentMethod: boolean;
  cardBrand: string;
  cardLast4: string;
  cardExpMonth: number;
  cardExpYear: number;
  isLoadingUsage: boolean;
  periodStart: Date;
  periodEnd: Date;
  totalCostUsd: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  usageByModel: Record<string, ModelUsage>;
  apiKeyPreference: ApiKeyPreference;
}

export function accountStateEvent(type: 'init' | 'snapshot', vm: AccountViewState): JsonRecord {
  const eligible = vm.hasLoadedAuthState && vm.isAuthenticated && vm.hasPaymentMethod;
  const badge = !vm.hasLoadedAuthState ? 'Account required' : eligible ? 'Billing ready' : 'Setup required';
  const description = !vm.hasLoadedAuthState
    ? 'Sign in and add payment to use Basil Cloud.'
    : !vm.isAuthenticated
      ? 'Sign in to continue with Basil Cloud.'
      : !vm.hasPaymentMethod
        ? 'Add a payment method to continue with Basil Cloud.'
        : 'Cloud AI access through your Basil account, with usage billed to your account.';
  const event: JsonRecord = {
    type,
    isAuthenticated: vm.isAuthenticated,
    userEmail: vm.userEmail,
    subscriptionStatus: vm.subscriptionStatus,
    hasPaymentMethod: vm.hasPaymentMethod,
    cardBrand: vm.hasPaymentMethod ? formatCardBrand(vm.cardBrand) : '',
    cardLast4: vm.cardLast4,
    cardExpiration: vm.hasPaymentMethod ? `${vm.cardExpMonth}/${vm.cardExpYear}` : '',
    apiKeyPreference: vm.apiKeyPreference,
    basilCloudSelected: isBasilCloudAlias(vm.apiKeyPreference),
    basilCloudBadge: badge,
    basilCloudDescription: description,
    isLoadingUsage: vm.isLoadingUsage,
    currentPeriodFormatted: formatUsagePeriod(vm.periodStart, vm.periodEnd),
    totalCostFormatted: `$${vm.totalCostUsd.toFixed(2)}`,
    totalTokensFormatted: formatTokenTotal(vm.totalInputTokens + vm.totalOutputTokens),
    usageByModel: Object.keys(vm.usageByModel)
      .sort()
      .map((model) => ({ model, costUsd: vm.usageByModel[model]?.costUsd ?? 0 })),
  };
  if (type === 'init') event.protocolVersion = 1;
  return event;
}

export interface AccountPanelDeps extends SettingsPanelDeps {
  auth: AuthService;
  openExternal: (url: string) => Promise<void>;
}

/** Port of `SettingsShellWindowController+AccountSettings`. Google sign-in finishes through `basil://auth/callback`, which reaches this panel as an auth change. */
export class AccountSettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  private windowId: string | null = null;
  private loadGeneration = 0;
  private snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  private authChangeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly vm: AccountViewState;

  constructor(private readonly deps: AccountPanelDeps) {
    const now = new Date();
    this.vm = { hasLoadedAuthState: false, isAuthenticated: false, userEmail: '', subscriptionStatus: '', hasPaymentMethod: false, cardBrand: '', cardLast4: '', cardExpMonth: 0, cardExpYear: 0, isLoadingUsage: false, periodStart: now, periodEnd: now, totalCostUsd: 0, totalInputTokens: 0, totalOutputTokens: 0, usageByModel: {}, apiKeyPreference: deps.auth.preference };
    deps.auth.onChange(() => this.authChanged());
  }

  get viewState(): Readonly<AccountViewState> {
    return this.vm;
  }

  async handleReady(windowId: string): Promise<void> {
    this.windowId = windowId;
    const generation = ++this.loadGeneration;
    await this.deps.auth.ensurePreferenceLoaded();
    await this.loadData();
    if (generation !== this.loadGeneration || this.windowId !== windowId) return;
    this.send(accountStateEvent('init', this.vm));
  }

  handleSettingsClosed(): void {
    this.windowId = null;
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = null;
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    this.windowId = windowId;
    const type = str(body.type);
    const requestId = requestIdOf(body);
    if (!requestId) {
      logMalformed('ACCOUNT_SETTINGS', type);
      return;
    }
    const auth = this.deps.auth;
    switch (type) {
      case 'requestLogin':
      case 'requestSignup': {
        if (typeof body.email !== 'string' || typeof body.password !== 'string' || (type === 'requestSignup' && typeof body.confirmPassword !== 'string')) {
          logMalformed('ACCOUNT_SETTINGS', type);
          return;
        }
        if (type === 'requestSignup') {
          if (body.password !== body.confirmPassword) return this.result(requestId, 'error', "Passwords don't match");
          if ([...body.password].length < 8) return this.result(requestId, 'error', 'Password must be at least 8 characters');
        }
        try {
          if (type === 'requestLogin') await auth.login(body.email, body.password);
          else await auth.register(body.email, body.password);
          this.result(requestId, 'success');
          this.snapshotNow();
        } catch (error) {
          this.result(requestId, 'error', error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case 'requestGoogleSignIn':
        try {
          await this.deps.openExternal(await auth.getGoogleAuthUrl());
          this.result(requestId, 'success', 'Complete sign-in in your browser, then return here.');
        } catch {
          this.result(requestId, 'error', 'Failed to start Google sign-in.');
        }
        return;
      case 'requestSignOut':
        await auth.logout();
        this.loadFromAuthService();
        this.result(requestId, 'success');
        this.snapshotNow();
        return;
      case 'requestSetApiKeyPreference': {
        if (typeof body.preference !== 'string') {
          logMalformed('ACCOUNT_SETTINGS', type);
          return;
        }
        const preference = parseApiKeyPreference(body.preference);
        if (!preference) return this.result(requestId, 'error', 'Unrecognized preference.');
        this.vm.apiKeyPreference = preference;
        auth.setPreference(preference);
        if (isBasilCloudAlias(preference)) await this.loadAuthStateIfNeeded();
        this.result(requestId, 'success');
        this.snapshotNow();
        return;
      }
      case 'requestPaymentSetup':
        await this.deps.openExternal(PAYMENT_SETUP_URL);
        this.result(requestId, 'success', "Opened payment setup in your browser. Refresh below once you're done.");
        return;
      case 'requestRefreshPaymentAndUsage':
        await this.loadData();
        this.result(requestId, 'success');
        this.snapshotNow();
        return;
      case 'requestDeleteAccount':
        try {
          await auth.deleteAccount();
          this.loadFromAuthService();
          this.result(requestId, 'success');
          this.snapshotNow();
        } catch (error) {
          this.result(requestId, 'error', error instanceof Error ? error.message : String(error));
        }
        return;
      default:
        logMalformed('ACCOUNT_SETTINGS', type);
    }
  }

  private async loadData(): Promise<void> {
    await this.loadAuthStateIfNeeded();
    if (this.vm.isAuthenticated) {
      await this.loadPaymentMethod();
      await this.loadUsage();
    }
  }

  private async loadAuthStateIfNeeded(): Promise<void> {
    this.vm.hasLoadedAuthState = true;
    await this.deps.auth.ensureSession();
    this.loadFromAuthService();
  }

  private loadFromAuthService(): void {
    const auth = this.deps.auth;
    this.vm.isAuthenticated = auth.isAuthenticated;
    this.vm.hasPaymentMethod = auth.hasPaymentMethod;
    this.vm.apiKeyPreference = auth.preference;
    this.vm.userEmail = auth.currentUser?.email ?? '';
    this.vm.subscriptionStatus = auth.currentUser?.subscriptionStatus ?? '';
  }

  private async loadPaymentMethod(): Promise<void> {
    const token = await this.deps.auth.getAccessToken();
    if (!token) return;
    try {
      const method = await this.deps.auth.authClient.getPaymentMethod(token);
      this.vm.hasPaymentMethod = method.hasPaymentMethod;
      this.vm.cardBrand = method.cardBrand ?? '';
      this.vm.cardLast4 = method.cardLast4 ?? '';
      this.vm.cardExpMonth = method.cardExpMonth ?? 0;
      this.vm.cardExpYear = method.cardExpYear ?? 0;
    } catch {
      // The card stays as last loaded, as the Swift view model does.
    }
  }

  private async loadUsage(): Promise<void> {
    const token = await this.deps.auth.getAccessToken();
    if (!token) return;
    this.vm.isLoadingUsage = true;
    try {
      const usage = await this.deps.auth.authClient.getCurrentUsage(token);
      this.vm.periodStart = usage.periodStart;
      this.vm.periodEnd = usage.periodEnd;
      this.vm.totalCostUsd = usage.totalCostUsd;
      this.vm.totalInputTokens = usage.totalInputTokens;
      this.vm.totalOutputTokens = usage.totalOutputTokens;
      this.vm.usageByModel = usage.usageByModel;
    } catch {
      // Usage stays as last loaded.
    }
    this.vm.isLoadingUsage = false;
  }

  /** The preference is observed from the start; the rest of the auth state only once it has been loaded, so nothing here reads the Keychain early. */
  private authChanged(): void {
    if (!this.vm.hasLoadedAuthState) {
      this.vm.apiKeyPreference = this.deps.auth.preference;
      this.scheduleSnapshot();
      return;
    }
    if (this.authChangeTimer) clearTimeout(this.authChangeTimer);
    this.authChangeTimer = setTimeout(() => {
      this.authChangeTimer = null;
      void (async () => {
        const wasAuthenticated = this.vm.isAuthenticated;
        this.loadFromAuthService();
        this.scheduleSnapshot();
        if (this.vm.isAuthenticated && !wasAuthenticated) {
          await this.loadPaymentMethod();
          await this.loadUsage();
          this.scheduleSnapshot();
        }
      })();
    }, AUTH_CHANGE_DEBOUNCE_MS);
  }

  private scheduleSnapshot(): void {
    if (!this.windowId) return;
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      this.send(accountStateEvent('snapshot', this.vm));
    }, SNAPSHOT_DEBOUNCE_MS);
  }

  private snapshotNow(): void {
    this.send(accountStateEvent('snapshot', this.vm));
  }

  private result(requestId: string, status: 'success' | 'error', message?: string): void {
    const event: JsonRecord = { type: 'intentResult', requestId, status };
    if (message !== undefined) event.message = message;
    this.send(event);
  }

  private send(event: JsonRecord): void {
    if (this.windowId) this.deps.emit(this.windowId, BRIDGE, event);
  }
}
