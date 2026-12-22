/**
 * Host-only authenticated HTTP client for loopback requests to the local Basil backend.
 * Uses `host_token` strictly inside the Electron main process (never exposed to renderers).
 */

/** A non-2xx response from `requestJson`, with the backend's FastAPI `detail` message when it sent a string one. */
export class BackendHttpError extends Error {
  readonly detail: string | null;

  constructor(readonly status: number, method: string, routePath: string, body: string) {
    super(`HTTP ${status} ${method} ${routePath}: ${body.slice(0, 200)}`);
    this.name = 'BackendHttpError';
    let detail: string | null = null;
    try {
      const parsed = JSON.parse(body) as { detail?: unknown };
      if (typeof parsed?.detail === 'string' && parsed.detail) detail = parsed.detail;
    } catch {
      detail = null;
    }
    this.detail = detail;
  }
}

/** Splits a response body into lines, dropping a trailing carriage return; `onLine` returning `false` cancels the read. */
async function readBodyLines(body: ReadableStream<Uint8Array>, onLine: (line: string) => boolean | void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      let newline = buffered.indexOf('\n');
      while (newline >= 0) {
        if (onLine(buffered.slice(0, newline).replace(/\r$/, '')) === false) {
          await reader.cancel().catch(() => undefined);
          return;
        }
        buffered = buffered.slice(newline + 1);
        newline = buffered.indexOf('\n');
      }
    }
    buffered += decoder.decode();
    if (buffered) onLine(buffered.replace(/\r$/, ''));
  } finally {
    reader.releaseLock();
  }
}

export class BackendApiClient {
  constructor(
    private readonly getPort: () => string,
    private readonly getHostToken: () => string | null,
  ) {}

  getBaseUrl(): string {
    return `http://127.0.0.1:${this.getPort()}`;
  }

  private buildHeaders(hasJsonBody: boolean): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (hasJsonBody) {
      headers['Content-Type'] = 'application/json';
    }
    const token = this.getHostToken();
    if (token) {
      headers['X-Basil-Token'] = token;
    }
    return headers;
  }

  async requestJson<T>(
    method: 'GET' | 'PUT' | 'POST' | 'DELETE' | 'PATCH',
    routePath: string,
    body?: unknown,
    timeoutMs = 8000,
  ): Promise<T> {
    const normalizedPath = routePath.startsWith('/') ? routePath : `/${routePath}`;
    const url = `${this.getBaseUrl()}${normalizedPath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        method,
        headers: this.buildHeaders(body !== undefined),
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new BackendHttpError(response.status, method, normalizedPath, text);
      }
      if (response.status === 204) {
        return {} as T;
      }
      return (await response.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Like `requestJson`, but returns the status and parsed body (or null) for every status instead of throwing on 4xx/5xx. */
  async requestRaw(
    method: 'GET' | 'PUT' | 'POST' | 'DELETE' | 'PATCH',
    routePath: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
    timeoutMs = 8000,
  ): Promise<{ status: number; data: unknown }> {
    const normalizedPath = routePath.startsWith('/') ? routePath : `/${routePath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${this.getBaseUrl()}${normalizedPath}`, {
        method,
        headers: { ...this.buildHeaders(body !== undefined), ...extraHeaders },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const text = await response.text().catch(() => '');
      let data: unknown = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
      }
      return { status: response.status, data };
    } finally {
      clearTimeout(timer);
    }
  }

  /** A `multipart/form-data` POST, such as the agent task audio upload. Returns the status and parsed body (or null) for every status. */
  async postMultipart(routePath: string, form: FormData, timeoutMs = 30_000): Promise<{ status: number; data: unknown }> {
    const { status, text } = await this.postMultipartText(routePath, form, timeoutMs);
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return { status, data };
  }

  /** `postMultipart` with the body left as text, for a route whose answer may not be JSON. */
  async postMultipartText(routePath: string, form: FormData, timeoutMs = 30_000): Promise<{ status: number; text: string }> {
    const normalizedPath = routePath.startsWith('/') ? routePath : `/${routePath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${this.getBaseUrl()}${normalizedPath}`, {
        method: 'POST',
        headers: this.buildHeaders(false),
        body: form,
        signal: controller.signal,
      });
      return { status: response.status, text: await response.text().catch(() => '') };
    } finally {
      clearTimeout(timer);
    }
  }

  /** A GET whose body is binary, such as a recording; throws `BackendHttpError` on 4xx/5xx. */
  async getBytes(routePath: string, timeoutMs = 30_000): Promise<Buffer> {
    const normalizedPath = routePath.startsWith('/') ? routePath : `/${routePath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = this.buildHeaders(false);
      delete headers.Accept;
      const response = await fetch(`${this.getBaseUrl()}${normalizedPath}`, { method: 'GET', headers, signal: controller.signal });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new BackendHttpError(response.status, 'GET', normalizedPath, text);
      }
      return Buffer.from(await response.arrayBuffer());
    } finally {
      clearTimeout(timer);
    }
  }

  /** Reads a long-lived GET, such as a server-sent event stream, one text line at a time until the body ends or `signal` aborts. Ends quietly on abort; throws `BackendHttpError` on 4xx/5xx. */
  async streamLines(routePath: string, onLine: (line: string) => void, signal: AbortSignal): Promise<void> {
    const normalizedPath = routePath.startsWith('/') ? routePath : `/${routePath}`;
    const headers = this.buildHeaders(false);
    headers.Accept = 'text/event-stream';
    let response: Response;
    try {
      response = await fetch(`${this.getBaseUrl()}${normalizedPath}`, { method: 'GET', headers, signal });
    } catch (error) {
      if (signal.aborted) return;
      throw error;
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new BackendHttpError(response.status, 'GET', normalizedPath, text);
    }
    if (!response.body) return;
    try {
      await readBodyLines(response.body, onLine);
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }

  /**
   * POSTs JSON or multipart form data and reads the response one line at a time, as Swift's `URLSession.bytes(for:)` plus `lines` does for NDJSON streams. `idleTimeoutMs` mirrors `URLRequest.timeoutInterval`: it limits the wait between chunks, not the whole stream. On a non-2xx status the body is not streamed; its first line is returned instead. Resolves with `aborted: true` when `signal` aborts; returning `false` from `onLine` stops reading.
   */
  async postStreamLines(
    routePath: string,
    body: FormData | Record<string, unknown> | undefined,
    onLine: (line: string) => boolean | void,
    options: { signal?: AbortSignal; accept?: string; idleTimeoutMs?: number } = {},
  ): Promise<{ status: number; errorLine: string | null; aborted: boolean }> {
    const normalizedPath = routePath.startsWith('/') ? routePath : `/${routePath}`;
    const isForm = body instanceof FormData;
    const headers = this.buildHeaders(body !== undefined && !isForm);
    headers.Accept = options.accept ?? 'application/x-ndjson';
    const controller = new AbortController();
    const external = options.signal;
    const forwardAbort = (): void => controller.abort();
    if (external?.aborted) return { status: 0, errorLine: null, aborted: true };
    external?.addEventListener('abort', forwardAbort, { once: true });
    const idleTimeoutMs = options.idleTimeoutMs ?? 600_000;
    let timedOut = false;
    let timer: NodeJS.Timeout | null = null;
    const armIdleTimer = (): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, idleTimeoutMs);
    };
    const finish = (status: number, errorLine: string | null): { status: number; errorLine: string | null; aborted: boolean } => ({
      status,
      errorLine,
      aborted: Boolean(external?.aborted),
    });
    armIdleTimer();
    try {
      const response = await fetch(`${this.getBaseUrl()}${normalizedPath}`, {
        method: 'POST',
        headers,
        body: isForm ? body : body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        const firstLine = text.split('\n').find((line) => line.trim().length > 0) ?? null;
        return finish(response.status, firstLine);
      }
      if (response.body) {
        await readBodyLines(response.body, (line) => {
          armIdleTimer();
          return onLine(line);
        });
      }
      return finish(response.status, null);
    } catch (error) {
      if (external?.aborted) return finish(0, null);
      if (timedOut) throw new Error('The request timed out.');
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      external?.removeEventListener('abort', forwardAbort);
    }
  }

  getJson<T>(routePath: string, timeoutMs?: number): Promise<T> {
    return this.requestJson<T>('GET', routePath, undefined, timeoutMs);
  }

  putJson<T>(routePath: string, body: unknown, timeoutMs?: number): Promise<T> {
    return this.requestJson<T>('PUT', routePath, body, timeoutMs);
  }

  postJson<T>(routePath: string, body?: unknown, timeoutMs?: number): Promise<T> {
    return this.requestJson<T>('POST', routePath, body, timeoutMs);
  }

  deleteJson<T>(routePath: string, timeoutMs?: number): Promise<T> {
    return this.requestJson<T>('DELETE', routePath, undefined, timeoutMs);
  }
}
