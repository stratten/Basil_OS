/** The slice of Electron's `app` that single-instance handling uses, so a test can supply a fake. */
export interface SingleInstanceApp {
  requestSingleInstanceLock(): boolean;
  on(event: 'second-instance', listener: (event: unknown, argv: string[]) => void): unknown;
}

export interface SingleInstanceOptions {
  platform: NodeJS.Platform;
  /** A validation session coexists with the owner's real Basil, so it never takes or yields the lock. */
  isValidation: boolean;
}

/** The `basil://` links on a launch command line, which Windows and Linux pass as arguments where macOS sends an `open-url` event. */
export function basilUrlsIn(argv: readonly string[]): string[] {
  return argv.filter((arg) => arg.startsWith('basil://'));
}

/**
 * Makes Basil a single instance on Windows and Linux, where launching the app again would otherwise start a second host and a second backend fighting over the same data folder and port.
 *
 * Returns false when another Basil already holds the lock, and the caller must exit: that running copy receives `onSecondInstance` with this launch's command line. macOS keeps one instance through Launch Services and reopens through `activate`, so it never takes the lock.
 */
export function claimSingleInstance(app: SingleInstanceApp, options: SingleInstanceOptions, onSecondInstance: (argv: string[]) => void): boolean {
  if (options.platform === 'darwin' || options.isValidation) return true;
  if (!app.requestSingleInstanceLock()) return false;
  app.on('second-instance', (_event, argv) => onSecondInstance(argv));
  return true;
}
