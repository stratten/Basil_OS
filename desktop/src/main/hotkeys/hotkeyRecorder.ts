import type { Input, WebContents } from 'electron';

/** The parts of Electron's `Input` the recorder reads. */
export type RecorderInput = Pick<Input, 'type' | 'key' | 'code' | 'isAutoRepeat' | 'shift' | 'control' | 'alt' | 'meta'>;

const MODIFIER_CODES: ReadonlyArray<[string, string]> = [
  ['Alt', '⌥'],
  ['Meta', '⌘'],
  ['Control', '⌃'],
  ['Shift', '⇧'],
];

const NAMED_KEYS: Readonly<Record<string, string>> = {
  Enter: '↩',
  NumpadEnter: '↩',
  Tab: '⇥',
  Space: 'Space',
  Backspace: '⌫',
  Escape: '⎋',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowDown: '↓',
  ArrowUp: '↑',
};

const PUNCTUATION_KEYS: Readonly<Record<string, string>> = {
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`', IntlBackslash: '§',
};

function modifierSymbol(code: string): string | null {
  return MODIFIER_CODES.find(([prefix]) => code.startsWith(prefix))?.[1] ?? null;
}

/** The key's label as `HotkeyRecordingCapture.displayString` writes it. The physical key code is used, so Option does not turn a letter into an accented character. */
function keyLabel(input: RecorderInput): string | null {
  const named = NAMED_KEYS[input.code];
  if (named) return named;
  if (/^Key[A-Z]$/.test(input.code)) return input.code.slice(3);
  if (/^(Digit|Numpad)[0-9]$/.test(input.code)) return input.code.slice(-1);
  if (/^F([1-9]|1[0-9]|20)$/.test(input.code)) return input.code;
  const punctuation = PUNCTUATION_KEYS[input.code];
  if (punctuation) return punctuation;
  return input.key.length === 1 ? input.key.toUpperCase() : null;
}

/** The capture rules of `HotkeyRecordingCapture`, free of Electron so tests can drive them: a key with its held modifiers, or one modifier pressed twice within 0.3 seconds. */
export class HotkeyCaptureState {
  private lastModifierPress: { symbol: string; at: number } | null = null;

  /** Returns whether the input is consumed, and the captured display string when the capture is complete. */
  handle(input: RecorderInput, now: number): { consumed: boolean; captured?: string } {
    const symbol = modifierSymbol(input.code);
    if (symbol) {
      if (input.type === 'keyDown' && !input.isAutoRepeat) {
        const last = this.lastModifierPress;
        if (last && last.symbol === symbol && now - last.at <= 300) return { consumed: true, captured: `${symbol}+${symbol}` };
        this.lastModifierPress = { symbol, at: now };
      }
      return { consumed: true };
    }
    if (input.type !== 'keyDown') return { consumed: false };
    const key = keyLabel(input);
    if (!key) return { consumed: false };
    const modifiers = `${input.meta ? '⌘' : ''}${input.control ? '⌃' : ''}${input.alt ? '⌥' : ''}${input.shift ? '⇧' : ''}`;
    return { consumed: true, captured: modifiers + key };
  }
}

export interface HotkeyRecorderDeps {
  contentsFor(windowId: string): WebContents | null;
  /** `HotkeyService.suspendListeners` and `resumeListeners`: Basil's own hotkeys stay quiet while keys are recorded. */
  suspendHotkeys(): void;
  resumeHotkeys(): void;
  now?: () => number;
}

interface ActiveCapture {
  contents: WebContents;
  listener: (event: Electron.Event, input: Input) => void;
  onCaptured: (display: string) => void;
  onCanceled: () => void;
}

/** Port of `HotkeyRecordingCapture`: records the next key combination typed into one window, the way the Swift host's local event monitor does. */
export class HotkeyRecorder {
  private active: ActiveCapture | null = null;

  constructor(private readonly deps: HotkeyRecorderDeps) {}

  get isCapturing(): boolean {
    return this.active !== null;
  }

  /** Starts a capture in the window. A capture already running is left alone, as in Swift, and false is returned. */
  start(windowId: string, onCaptured: (display: string) => void, onCanceled: () => void): boolean {
    if (this.active) return false;
    const contents = this.deps.contentsFor(windowId);
    if (!contents || contents.isDestroyed()) return false;
    const state = new HotkeyCaptureState();
    const listener = (event: Electron.Event, input: Input) => {
      const outcome = state.handle(input, (this.deps.now ?? Date.now)());
      if (outcome.consumed) event.preventDefault();
      if (outcome.captured !== undefined) {
        const callback = this.active?.onCaptured;
        this.finish();
        callback?.(outcome.captured);
      }
    };
    contents.on('before-input-event', listener);
    contents.once('destroyed', () => {
      if (this.active?.contents === contents) this.cancel();
    });
    this.active = { contents, listener, onCaptured, onCanceled };
    this.deps.suspendHotkeys();
    return true;
  }

  /** Ends a capture without a binding and reports it canceled. */
  cancel(): void {
    const callback = this.active?.onCanceled;
    if (!this.active) return;
    this.finish();
    callback?.();
  }

  private finish(): void {
    const active = this.active;
    if (!active) return;
    this.active = null;
    if (!active.contents.isDestroyed()) active.contents.removeListener('before-input-event', active.listener);
    this.deps.resumeHotkeys();
  }
}
