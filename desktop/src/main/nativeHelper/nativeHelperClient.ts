import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';

export interface NativeHelperEvent {
  method: string;
  params: Record<string, unknown>;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

export interface NativeHelperClientOptions {
  rpcTimeoutMs?: number;
  autoRestart?: boolean;
  maxRestartBackoffMs?: number;
  spawnArgs?: string[];
}

export class NativeHelperClient extends EventEmitter {
  private child: ChildProcess | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private stopping = false;
  private restartAttempt = 0;
  private restartTimer: NodeJS.Timeout | null = null;
  private readonly rpcTimeoutMs: number;
  private readonly autoRestart: boolean;
  private readonly maxRestartBackoffMs: number;
  private readonly spawnArgs: string[];

  constructor(
    private readonly binaryPath: string,
    optionsOrTimeout: number | NativeHelperClientOptions = 15_000,
  ) {
    super();
    if (typeof optionsOrTimeout === 'number') {
      this.rpcTimeoutMs = optionsOrTimeout;
      this.autoRestart = false;
      this.maxRestartBackoffMs = 5_000;
      this.spawnArgs = [];
    } else {
      this.rpcTimeoutMs = optionsOrTimeout.rpcTimeoutMs ?? 15_000;
      this.autoRestart = optionsOrTimeout.autoRestart ?? false;
      this.maxRestartBackoffMs = optionsOrTimeout.maxRestartBackoffMs ?? 5_000;
      this.spawnArgs = optionsOrTimeout.spawnArgs ?? [];
    }
  }

  get isRunning(): boolean {
    return this.child !== null && !this.child.killed;
  }

  async start(): Promise<Record<string, unknown>> {
    this.stopping = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    const args = this.spawnArgs.length > 0
      ? this.spawnArgs
      : ['--protocol', 'basil-native-helper/v1', '--parent-pid', String(process.pid)];

    this.child = spawn(this.binaryPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });

    if (!this.child.stdout || !this.child.stdin) {
      throw new Error('Native helper failed to expose stdio pipes.');
    }

    const rl = readline.createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    rl.on('line', (line) => this.handleLine(line));

    this.child.stderr?.on('data', (chunk: Buffer) => {
      this.emit('stderr', chunk.toString('utf8'));
    });

    this.child.on('exit', (code, signal) => {
      this.failAllPending(new Error(`Native helper exited (code=${String(code)}, signal=${String(signal)})`));
      this.child = null;
      if (!this.stopping) {
        this.emit('unexpectedExit', { code, signal });
        if (this.autoRestart) {
          this.scheduleRestart();
        }
      }
    });

    const hello = await this.request('system.hello', {});
    this.restartAttempt = 0;
    return hello as Record<string, unknown>;
  }

  private scheduleRestart(): void {
    const delayMs = Math.min(this.maxRestartBackoffMs, 200 * (2 ** this.restartAttempt));
    this.restartAttempt += 1;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.stopping) return;
      void this.start().then(
        (hello) => this.emit('restarted', hello),
        (err) => {
          this.emit('restartError', err);
          if (!this.stopping && this.autoRestart) {
            this.scheduleRestart();
          }
        },
      );
    }, delayMs);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const proc = this.child;
    if (!proc) return;
    this.child = null;
    proc.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const killer = setTimeout(() => {
        if (!proc.killed) proc.kill('SIGKILL');
        resolve();
      }, 2_000);
      proc.once('exit', () => {
        clearTimeout(killer);
        resolve();
      });
    });
  }

  request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = this.rpcTimeoutMs,
  ): Promise<T> {
    const proc = this.child;
    if (!proc || !proc.stdin || proc.killed) {
      return Promise.reject(new Error(`Native helper is not running (method=${method}).`));
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Native helper RPC timed out after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      proc.stdin!.write(payload, 'utf8');
    });
  }

  private handleLine(rawLine: string): void {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      this.emit('protocolError', trimmed);
      return;
    }

    if (typeof parsed.id === 'number') {
      const entry = this.pending.get(parsed.id);
      if (!entry) return;
      this.pending.delete(parsed.id);
      clearTimeout(entry.timer);
      if (parsed.error && typeof parsed.error === 'object') {
        const err = parsed.error as { message?: string; code?: number };
        entry.reject(new Error(`Helper error ${String(err.code ?? -1)}: ${err.message ?? 'unknown'}`));
      } else {
        entry.resolve(parsed.result);
      }
      return;
    }

    if (typeof parsed.method === 'string') {
      this.emit('event', {
        method: parsed.method,
        params: (parsed.params as Record<string, unknown>) ?? {},
      } satisfies NativeHelperEvent);
    }
  }

  private failAllPending(error: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(error);
      this.pending.delete(id);
    }
  }
}
