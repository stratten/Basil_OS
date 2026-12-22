const FIRST_MESSAGE_TIMEOUT_MS = 30_000;
const FORCE_TERMINATE_MESSAGE = '{"action":"force_terminate","reason":"shutdown"}';

export interface LiveSocketHandlers {
  /** Every text frame, including the first one that proves the connection. */
  message(text: string): void;
  /** The socket failed or closed after it connected. Called at most once. */
  failed(message: string): void;
}

/** Decodes a frame as `URLSessionWebSocketTask.Message` handling does: text as is, binary as UTF-8. */
async function frameText(data: unknown): Promise<string | null> {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8');
  if (typeof Blob !== 'undefined' && data instanceof Blob) return Buffer.from(await data.arrayBuffer()).toString('utf8');
  return null;
}

/**
 * One `/whisper-live/asr` socket for a single audio source. `connect` resolves on the backend's first message, the readiness signal `startListening` waits for, and rejects with the timeout message after 30 seconds.
 */
export class LiveAudioSocket {
  private socket: WebSocket | null = null;
  private connected = false;
  private closedByHost = false;
  private reportedFailure = false;

  constructor(
    private readonly url: string,
    private readonly protocols: string[],
    private readonly handlers: LiveSocketHandlers,
  ) {}

  connect(timeoutMessage: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (error: Error | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          this.closedByHost = true;
          try {
            this.socket?.close();
          } catch {
            // The socket may not have opened yet.
          }
          reject(error);
        } else {
          resolve();
        }
      };
      const timer = setTimeout(() => settle(new Error(timeoutMessage)), FIRST_MESSAGE_TIMEOUT_MS);
      let socket: WebSocket;
      try {
        socket = new WebSocket(this.url, this.protocols);
      } catch (err) {
        settle(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      socket.binaryType = 'arraybuffer';
      this.socket = socket;
      socket.addEventListener('message', (event) => {
        void frameText(event.data).then((text) => {
          if (text === null || this.closedByHost) return;
          if (!this.connected) {
            this.connected = true;
            settle(null);
          }
          this.handlers.message(text);
        });
      });
      socket.addEventListener('error', () => {
        if (!this.connected) settle(new Error('Socket is not connected'));
      });
      socket.addEventListener('close', (event) => {
        if (!this.connected) {
          settle(new Error(event.reason ? `Socket is not connected: ${event.reason}` : 'Socket is not connected'));
          return;
        }
        this.reportFailure(event.reason ? `Socket is not connected: ${event.reason}` : `Socket is not connected (close code ${event.code})`);
      });
    });
  }

  get isOpen(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN && !this.closedByHost;
  }

  /** Sends a text frame; returns false when the socket can no longer carry it, which the caller treats as a failed send. */
  sendText(text: string): boolean {
    if (!this.isOpen) return false;
    try {
      this.socket!.send(text);
      return true;
    } catch {
      return false;
    }
  }

  sendBinary(data: Buffer): boolean {
    if (!this.isOpen) return false;
    try {
      this.socket!.send(data);
      return true;
    } catch {
      return false;
    }
  }

  /** `terminateWebSocket`: asks the backend to finish the stream, then closes normally. */
  terminate(): void {
    if (this.isOpen) this.socket!.send(FORCE_TERMINATE_MESSAGE);
    this.cancel();
  }

  /** `URLSessionWebSocketTask.cancel()`: closes without further notifications. */
  cancel(): void {
    this.closedByHost = true;
    const socket = this.socket;
    if (!socket) return;
    try {
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close(1000);
    } catch {
      // Already closing.
    }
  }

  private reportFailure(message: string): void {
    if (this.closedByHost || this.reportedFailure) return;
    this.reportedFailure = true;
    this.handlers.failed(message);
  }
}
