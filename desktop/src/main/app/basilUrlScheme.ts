import type { AuthTokens } from '../auth/authClient';

export type McpConnectionCompletion = Record<string, string>;

export type BasilUrlAction =
  | { kind: 'authCallback'; tokens: AuthTokens }
  | { kind: 'mcpConnectionComplete'; info: McpConnectionCompletion }
  | { kind: 'slackOAuthCallback'; code: string; state: string }
  | { kind: 'slackOAuthError'; message: string }
  | { kind: 'ignored' };

const SLACK_MISSING_CODE_MESSAGE = 'Slack did not return a usable authorization code.';

/** Port of `AppDelegate.handleIncomingURL`: the browser hands sign-in and connection results back through `basil://`. */
export function parseBasilUrl(raw: string): BasilUrlAction {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { kind: 'ignored' };
  }
  if (url.protocol !== 'basil:') return { kind: 'ignored' };
  const params = url.searchParams;
  if (url.host === 'auth' && url.pathname === '/callback') {
    const accessToken = params.get('access_token');
    const refreshToken = params.get('refresh_token');
    if (accessToken === null || refreshToken === null) return { kind: 'ignored' };
    const expires = params.get('expires_in');
    const expiresIn = expires !== null && /^-?\d+$/.test(expires) ? Number(expires) : 900;
    return { kind: 'authCallback', tokens: { accessToken, refreshToken, tokenType: 'bearer', expiresIn } };
  }
  if (url.host === 'mcp' && url.pathname === '/connection_complete') {
    const info: McpConnectionCompletion = {};
    for (const [name, value] of params) info[name] = value;
    info.status ??= 'ok';
    return { kind: 'mcpConnectionComplete', info };
  }
  if (url.host === 'mcp' && url.pathname === '/slack_oauth_callback') {
    const error = params.get('error');
    if (error !== null) return { kind: 'slackOAuthError', message: params.get('error_description') ?? error };
    const code = params.get('code');
    const state = params.get('state');
    if (code === null || state === null) return { kind: 'slackOAuthError', message: SLACK_MISSING_CODE_MESSAGE };
    return { kind: 'slackOAuthCallback', code, state };
  }
  return { kind: 'ignored' };
}

export interface BasilUrlHandlerDeps {
  completeOAuth: (tokens: AuthTokens) => Promise<void>;
  completeSlackOAuth: (state: string, code: string) => Promise<unknown>;
  connectionCompleted: (info: McpConnectionCompletion) => void;
  log?: (message: string) => void;
}

/** Applies one `basil://` URL; the Slack exchange goes to the backend, which stores the tokens through the host socket, so only the outcome reaches the Connections tab. */
export async function handleBasilUrl(raw: string, deps: BasilUrlHandlerDeps): Promise<void> {
  const action = parseBasilUrl(raw);
  switch (action.kind) {
    case 'authCallback':
      await deps.completeOAuth(action.tokens).catch((error: unknown) => deps.log?.(`OAuth completion failed: ${error instanceof Error ? error.message : String(error)}`));
      return;
    case 'mcpConnectionComplete':
      deps.connectionCompleted(action.info);
      return;
    case 'slackOAuthError':
      deps.connectionCompleted({ status: 'error', message: action.message, connector_id: 'slack' });
      return;
    case 'slackOAuthCallback':
      try {
        const response = (await deps.completeSlackOAuth(action.state, action.code)) as { status?: unknown; connection?: { id?: unknown } | null; message?: unknown } | null;
        const info: McpConnectionCompletion = { status: typeof response?.status === 'string' ? response.status : 'ok', connector_id: 'slack' };
        if (typeof response?.connection?.id === 'string') info.connection_id = response.connection.id;
        if (typeof response?.message === 'string') info.message = response.message;
        deps.connectionCompleted(info);
      } catch (error) {
        deps.connectionCompleted({ status: 'error', message: `Slack sign-in could not be completed: ${error instanceof Error ? error.message : String(error)}`, connector_id: 'slack' });
      }
      return;
    case 'ignored':
      deps.log?.('Ignored a basil:// URL that matched no known callback.');
  }
}
