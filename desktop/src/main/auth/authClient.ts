/** Port of the client's `AuthClient` and `AuthModels`: the Basil account service the Account settings and the Setup Assistant sign in through. */
export const AUTH_SERVICE_BASE_URL = 'https://basilauthservice-production.up.railway.app';
export const PAYMENT_SETUP_URL = `${AUTH_SERVICE_BASE_URL}/web/payment`;

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  expiresIn: number;
}

export interface AuthUser {
  id: string;
  email: string;
  createdAt: Date;
  subscriptionStatus: string;
  hasPaymentMethod: boolean;
}

export interface PaymentMethodInfo {
  hasPaymentMethod: boolean;
  cardBrand: string | null;
  cardLast4: string | null;
  cardExpMonth: number | null;
  cardExpYear: number | null;
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface UsageInfo {
  periodStart: Date;
  periodEnd: Date;
  totalCostUsd: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  eventsCount: number;
  usageByModel: Record<string, ModelUsage>;
}

/** `AuthError` with its `errorDescription` as the message, so a caller can show `message` exactly as the Swift client shows `localizedDescription`. */
export class AuthError extends Error {
  constructor(readonly kind: 'invalidCredentials' | 'emailAlreadyRegistered' | 'networkError' | 'serverError' | 'tokenExpired' | 'notAuthenticated' | 'paymentRequired' | 'subscriptionInactive' | 'accountDeletionBlocked' | 'decoding', message: string) {
    super(message);
  }

  static network(detail: string): AuthError {
    return new AuthError('networkError', `Network error: ${detail}`);
  }

  static server(code: number): AuthError {
    return new AuthError('serverError', `Server error (code: ${code})`);
  }

  static readonly notAuthenticated = () => new AuthError('notAuthenticated', 'Not authenticated');
}

/** The auth service's dates: ISO 8601 with or without fractional seconds, or a PostgreSQL `yyyy-MM-dd HH:mm:ss[.SSS]` timestamp in UTC. */
export function parseAuthDate(value: unknown): Date {
  if (typeof value !== 'string') throw new AuthError('decoding', 'Failed to decode response');
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/.test(value) ? new Date(value) : null;
  if (iso && !Number.isNaN(iso.getTime())) return iso;
  const postgres = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(\.\d{3})?$/.exec(value);
  if (postgres) {
    const date = new Date(`${postgres[1]}T${postgres[2]}${postgres[3] ?? ''}Z`);
    if (!Number.isNaN(date.getTime())) return date;
  }
  throw new AuthError('decoding', `Cannot decode date string: ${value}`);
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AuthError('decoding', 'Failed to decode response');
  return value as Record<string, unknown>;
}

function requiredString(raw: Record<string, unknown>, key: string): string {
  const value = raw[key];
  if (typeof value !== 'string') throw new AuthError('decoding', 'Failed to decode response');
  return value;
}

function requiredNumber(raw: Record<string, unknown>, key: string): number {
  const value = raw[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new AuthError('decoding', 'Failed to decode response');
  return value;
}

function optionalString(raw: Record<string, unknown>, key: string): string | null {
  return typeof raw[key] === 'string' ? (raw[key] as string) : null;
}

function optionalNumber(raw: Record<string, unknown>, key: string): number | null {
  return typeof raw[key] === 'number' ? (raw[key] as number) : null;
}

export function parseAuthTokens(value: unknown): AuthTokens {
  const raw = record(value);
  return { accessToken: requiredString(raw, 'access_token'), refreshToken: requiredString(raw, 'refresh_token'), tokenType: requiredString(raw, 'token_type'), expiresIn: requiredNumber(raw, 'expires_in') };
}

export function parseAuthUser(value: unknown): AuthUser {
  const raw = record(value);
  if (typeof raw.has_payment_method !== 'boolean') throw new AuthError('decoding', 'Failed to decode response');
  return { id: requiredString(raw, 'id'), email: requiredString(raw, 'email'), createdAt: parseAuthDate(raw.created_at), subscriptionStatus: requiredString(raw, 'subscription_status'), hasPaymentMethod: raw.has_payment_method };
}

export function parsePaymentMethod(value: unknown): PaymentMethodInfo {
  const raw = record(value);
  if (typeof raw.has_payment_method !== 'boolean') throw new AuthError('decoding', 'Failed to decode response');
  return { hasPaymentMethod: raw.has_payment_method, cardBrand: optionalString(raw, 'card_brand'), cardLast4: optionalString(raw, 'card_last4'), cardExpMonth: optionalNumber(raw, 'card_exp_month'), cardExpYear: optionalNumber(raw, 'card_exp_year') };
}

export function parseUsage(value: unknown): UsageInfo {
  const raw = record(value);
  const byModel = record(raw.usage_by_model);
  const usageByModel: Record<string, ModelUsage> = {};
  for (const [model, entry] of Object.entries(byModel)) {
    const usage = record(entry);
    usageByModel[model] = { inputTokens: requiredNumber(usage, 'input_tokens'), outputTokens: requiredNumber(usage, 'output_tokens'), costUsd: requiredNumber(usage, 'cost_usd') };
  }
  return {
    periodStart: parseAuthDate(raw.period_start),
    periodEnd: parseAuthDate(raw.period_end),
    totalCostUsd: requiredNumber(raw, 'total_cost_usd'),
    totalInputTokens: requiredNumber(raw, 'total_input_tokens'),
    totalOutputTokens: requiredNumber(raw, 'total_output_tokens'),
    eventsCount: requiredNumber(raw, 'events_count'),
    usageByModel,
  };
}

function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function errorField(body: unknown, key: string): string | null {
  return body && typeof body === 'object' && typeof (body as Record<string, unknown>)[key] === 'string' ? ((body as Record<string, unknown>)[key] as string) : null;
}

export type AuthFetch = (url: string, init: RequestInit) => Promise<Response>;

export class AuthClient {
  constructor(private readonly fetchImpl: AuthFetch = (url, init) => fetch(url, init), private readonly baseUrl = AUTH_SERVICE_BASE_URL) {}

  async register(email: string, password: string): Promise<AuthTokens> {
    const body = await this.post('/auth/register/email', { email, password });
    try {
      return parseAuthTokens(body);
    } catch {
      const message = errorField(body, 'error');
      if (message?.includes('already registered')) throw new AuthError('emailAlreadyRegistered', 'This email is already registered');
      throw AuthError.network(message ?? 'Failed to decode response');
    }
  }

  async login(email: string, password: string): Promise<AuthTokens> {
    const body = await this.post('/auth/login/email', { email, password });
    try {
      return parseAuthTokens(body);
    } catch {
      const message = errorField(body, 'error');
      if (message?.includes('Invalid')) throw new AuthError('invalidCredentials', 'Invalid email or password');
      throw AuthError.network(message ?? 'Failed to decode response');
    }
  }

  async startGoogleAuth(): Promise<string> {
    return requiredString(record(await this.get('/auth/google/start')), 'authorization_url');
  }

  async refreshToken(refreshToken: string): Promise<AuthTokens> {
    return parseAuthTokens(await this.post('/auth/refresh', { refresh_token: refreshToken }));
  }

  async logout(accessToken: string): Promise<void> {
    await this.post('/auth/logout', {}, accessToken);
  }

  async getCurrentUser(accessToken: string): Promise<AuthUser> {
    return parseAuthUser(await this.get('/auth/me', accessToken));
  }

  async getPaymentMethod(accessToken: string): Promise<PaymentMethodInfo> {
    return parsePaymentMethod(await this.get('/billing/payment-method', accessToken));
  }

  async getCurrentUsage(accessToken: string): Promise<UsageInfo> {
    return parseUsage(await this.get('/usage/current', accessToken));
  }

  /** A `400` (or the service's `500` catch-all) carries `{error, message}`; the message is the person-facing reason, shown verbatim. */
  async deleteAccount(accessToken: string): Promise<void> {
    const response = await this.send('DELETE', '/account', undefined, accessToken, 60_000);
    const body = parseJsonText(await response.text());
    if (response.status === 401) throw new AuthError('tokenExpired', 'Session expired. Please log in again.');
    if (response.status >= 400) {
      const message = errorField(body, 'message');
      if (message !== null && errorField(body, 'error') !== null) throw new AuthError('accountDeletionBlocked', message);
      throw AuthError.server(response.status);
    }
    const raw = record(body);
    if (typeof raw.success !== 'boolean' || typeof raw.message !== 'string') throw new AuthError('decoding', 'Failed to decode response');
  }

  private async get(endpoint: string, accessToken?: string): Promise<unknown> {
    const response = await this.send('GET', endpoint, undefined, accessToken, 30_000);
    const body = parseJsonText(await response.text());
    this.throwForStatus(response.status, null);
    return body;
  }

  private async post(endpoint: string, payload: unknown, accessToken?: string): Promise<unknown> {
    const response = await this.send('POST', endpoint, payload, accessToken, 60_000);
    const body = parseJsonText(await response.text());
    this.throwForStatus(response.status, errorField(body, 'error'));
    return body;
  }

  private throwForStatus(status: number, errorMessage: string | null): void {
    if (status === 401) throw new AuthError('tokenExpired', 'Session expired. Please log in again.');
    if (status === 402) throw new AuthError('paymentRequired', 'Payment method required');
    if (status === 403) throw new AuthError('subscriptionInactive', 'Subscription is not active');
    if (status >= 400) throw errorMessage !== null ? AuthError.network(errorMessage) : AuthError.server(status);
  }

  private async send(method: string, endpoint: string, payload: unknown, accessToken: string | undefined, timeoutMs: number): Promise<Response> {
    const headers: Record<string, string> = {};
    if (payload !== undefined) headers['Content-Type'] = 'application/json';
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    try {
      return await this.fetchImpl(`${this.baseUrl}${endpoint}`, { method, headers, body: payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      throw AuthError.network(error instanceof Error ? error.message : String(error));
    }
  }
}
