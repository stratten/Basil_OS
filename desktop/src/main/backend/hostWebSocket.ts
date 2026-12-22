import type { ConnectionTokenEntryCoordinator } from '../auth/connectionTokenEntry';
import { connectionSecretResult, parseConnectionSecretRequest } from '../auth/connectionTokenEntry';
import type { HostSecretResponder } from '../auth/hostSecrets';
import { NativeCommandValidationError, validateNativeCommand, type ValidatedNativeCommand } from './nativeCommandVerbs';

export interface HostWidgetState {
  canAcceptAgentTask: boolean;
  isProcessing: boolean;
  hasCompletedResult: boolean;
  rootTaskId: string | null;
}

export interface HostWebSocketDependencies {
  getPort: () => string;
  getHostToken: () => string | null;
  secrets: HostSecretResponder;
  connectionTokens: ConnectionTokenEntryCoordinator;
  /** POSTs a probe or command result back to the backend, as the client's `URLSession` calls do. */
  postResult: (routePath: string, body: Record<string, unknown>) => Promise<void>;
  probeAudioActivity: (excludedBundleIds: string[]) => Promise<Record<string, unknown>>;
  joinableCalendarEvents: (windowStart: unknown, windowEnd: unknown) => Promise<Record<string, unknown>>;
  /** Answers a `capture_request` by POSTing `/capture/capture-response`. */
  handleCaptureRequest: (json: Record<string, unknown>) => Promise<void>;
  canAcceptAgentTask: () => boolean;
  widgetState: () => HostWidgetState;
  runNativeCommand: (command: ValidatedNativeCommand) => void;
  openExternalUrl: (url: string) => void;
  onAppearanceUpdated: (appearanceSettings: Record<string, unknown>, revision: number | null) => void;
  onActivityCaptureUpdated: () => void;
  /** Every `event_type` message, for the hosts that react to backend events (scheduled runs, suggestions, meeting detection, downloads, agent tasks, transcription). */
  onEvent: (eventType: string, json: Record<string, unknown>) => void;
  /** `{event, data}` broadcasts from the transcription routes (`transcription_started`, `transcription_completed`, `model_ready`, and the rest). */
  onTranscriptionEvent?: (event: string, json: Record<string, unknown>) => void;
  onConnected?: () => void;
}

/** The address an `open_external_url` message may open: plain https with a host and no embedded credentials. */
export function externalUrlToOpen(json: Record<string, unknown>): string | null {
  const raw = json.url;
  if (typeof raw !== 'string' || raw.length > 4096 || /\s/.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Port of `WebSocketService`'s receive routing. Messages carrying `event_type` are events; messages carrying only `type` are host control messages (secrets, state queries). Kept strictly inside the main process: renderers never see `host_token` or secrets.
 */
export class HostWebSocketDispatcher {
  constructor(private readonly deps: HostWebSocketDependencies) {}

  async handleMessage(json: Record<string, unknown>, send: (message: Record<string, unknown>) => void): Promise<void> {
    const eventType = typeof json.event_type === 'string' ? json.event_type : null;
    if (eventType) {
      await this.handleEvent(eventType, json, send);
      return;
    }
    if (typeof json.event === 'string' && json.type === undefined) {
      this.deps.onTranscriptionEvent?.(json.event, json);
      return;
    }
    const type = typeof json.type === 'string' ? json.type : '';
    switch (type) {
      case 'operation_state_query':
        if (typeof json.request_id !== 'string') return;
        send({ type: 'operation_state_response', request_id: json.request_id, can_accept_agent_task: this.deps.canAcceptAgentTask(), timestamp: Date.now() / 1000 });
        return;
      case 'widget_state_query': {
        if (typeof json.request_id !== 'string') return;
        const state = this.deps.widgetState();
        send({
          type: 'widget_state_response',
          request_id: json.request_id,
          can_accept_agent_task: state.canAcceptAgentTask,
          is_processing: state.isProcessing,
          has_completed_result: state.hasCompletedResult,
          timestamp: Date.now() / 1000,
          ...(state.rootTaskId ? { root_task_id: state.rootTaskId } : {}),
        });
        return;
      }
      case 'mcp_token_store':
        await this.deps.secrets.handleMcpTokenStore(json);
        return;
      case 'mcp_token_request':
        await this.deps.secrets.handleMcpTokenRequest(json, send);
        return;
      case 'mcp_token_delete':
        await this.deps.secrets.handleMcpTokenDelete(json);
        return;
      case 'open_external_url': {
        const url = externalUrlToOpen(json);
        if (url) this.deps.openExternalUrl(url);
        return;
      }
      case 'provider_keys_request':
        await this.deps.secrets.handleProviderKeysRequest(json, send);
        return;
      case 'provider_key_store':
        await this.deps.secrets.handleProviderKeyStore(json, send);
        return;
      case 'provider_key_delete':
        await this.deps.secrets.handleProviderKeyDelete(json, send);
        return;
      case 'connection_secret_request': {
        const request = parseConnectionSecretRequest(json);
        if (!request) {
          if (typeof json.request_id === 'string' && json.request_id) {
            send(connectionSecretResult(json.request_id, { kind: 'failed', message: 'The Basil app rejected the connection request as malformed.' }, null));
          }
          return;
        }
        this.deps.connectionTokens.remember(request, send);
        return;
      }
      case 'connection_secret_cancel':
        if (typeof json.request_id === 'string') this.deps.connectionTokens.dismiss(json.request_id);
        return;
      default:
        return;
    }
  }

  private async handleEvent(eventType: string, json: Record<string, unknown>, send: (message: Record<string, unknown>) => void): Promise<void> {
    switch (eventType) {
      case 'appearance_updated': {
        const settings = json.appearance_settings;
        if (!settings || typeof settings !== 'object') return;
        this.deps.onAppearanceUpdated(settings as Record<string, unknown>, typeof json.revision === 'number' ? json.revision : null);
        return;
      }
      case 'activity_capture_updated':
        this.deps.onActivityCaptureUpdated();
        return;
      case 'audio_activity_probe': {
        if (typeof json.request_id !== 'string') return;
        const excluded = Array.isArray(json.excluded_bundle_ids) ? json.excluded_bundle_ids.filter((id): id is string => typeof id === 'string') : [];
        const result = await this.deps.probeAudioActivity(excluded).catch(() => ({ success: true, active_meeting_apps: [], current_calendar_event: null }));
        await this.deps.postResult('/audio-activity/probe-response', { ...result, request_id: json.request_id, timestamp: Date.now() }).catch(() => {});
        return;
      }
      case 'meeting_calendar_probe': {
        if (typeof json.request_id !== 'string') return;
        const result = await this.deps.joinableCalendarEvents(json.window_start, json.window_end).catch(() => ({ success: false, joinable_events: [] }));
        await this.deps.postResult('/meeting-detection/calendar-probe-response', { ...result, request_id: json.request_id, timestamp: Date.now() }).catch(() => {});
        return;
      }
      case 'native_command': {
        if (typeof json.request_id !== 'string') return;
        let body: Record<string, unknown>;
        try {
          const command = validateNativeCommand(String(json.verb ?? ''), (json.params as Record<string, unknown>) ?? {});
          this.deps.runNativeCommand(command);
          body = { request_id: json.request_id, success: true };
        } catch (error) {
          const message = error instanceof NativeCommandValidationError ? error.message : 'The command had no verb.';
          body = { request_id: json.request_id, success: false, error: message };
        }
        await this.deps.postResult('/app-control/native-command/result', body).catch(() => {});
        return;
      }
      case 'auth_token_request':
        await this.deps.secrets.handleAuthTokenRequest(json, send);
        return;
      case 'capture_request':
        await this.deps.handleCaptureRequest(json).catch(() => {});
        return;
      default:
        this.deps.onEvent(eventType, json);
        return;
    }
  }
}

/**
 * Reconnecting host-only WebSocket transport using `basil.token.<host_token>`.
 * Runs strictly in the Electron main process (F2).
 */
export class HostWebSocketClient {
  private ws: WebSocket | null = null;
  private stopping = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly connectionListeners = new Set<(connected: boolean) => void>();

  constructor(
    private readonly deps: HostWebSocketDependencies,
    private readonly dispatcher = new HostWebSocketDispatcher(deps),
  ) {}

  start(): void {
    this.stopping = false;
    this.connect();
  }

  stop(): void {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors during shutdown
      }
      this.ws = null;
    }
  }

  /** Sends on the open socket; the backend asks for secrets before the client would consider itself connected. */
  send(message: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  get isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  onConnectionChange(listener: (connected: boolean) => void): () => void {
    this.connectionListeners.add(listener);
    return () => this.connectionListeners.delete(listener);
  }

  /** Sends a raw text frame, such as `init_transcription`; returns whether the socket was open. */
  sendText(text: string): boolean {
    if (!this.isConnected) return false;
    this.ws!.send(text);
    return true;
  }

  /** Sends one binary frame; the backend reads a whole recording from a single frame. */
  sendBinary(data: Buffer): boolean {
    if (!this.isConnected) return false;
    this.ws!.send(data);
    return true;
  }

  private notifyConnection(connected: boolean): void {
    for (const listener of this.connectionListeners) listener(connected);
  }

  private connect(): void {
    if (this.stopping) return;
    const token = this.deps.getHostToken();
    const port = this.deps.getPort();
    if (!token) {
      this.scheduleReconnect();
      return;
    }

    const url = `ws://127.0.0.1:${port}/ws`;
    const ws = new WebSocket(url, ['basil.v1', `basil.token.${token}`]);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.reconnectAttempt = 0;
      this.deps.onConnected?.();
      this.notifyConnection(true);
    });

    ws.addEventListener('message', (event) => {
      try {
        const rawText = typeof event.data === 'string' ? event.data : Buffer.from(event.data as ArrayBuffer).toString('utf-8');
        const parsed = JSON.parse(rawText) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object') return;
        void this.dispatcher.handleMessage(parsed, (reply) => this.send(reply)).catch((err: unknown) => {
          // eslint-disable-next-line no-console
          console.warn('[BasilDesktop] Host WebSocket handler error:', err instanceof Error ? err.message : err);
        });
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn('[BasilDesktop] Host WebSocket message error:', err instanceof Error ? err.message : err);
      }
    });

    ws.addEventListener('close', () => {
      if (this.ws === ws) {
        this.ws = null;
        this.notifyConnection(false);
      }
      this.scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      // Close handler triggers exponential backoff reconnect
    });
  }

  private scheduleReconnect(): void {
    if (this.stopping || this.reconnectTimer) return;
    const delayMs = Math.min(10_000, 500 * Math.pow(2, Math.min(this.reconnectAttempt, 5)));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delayMs);
  }
}
