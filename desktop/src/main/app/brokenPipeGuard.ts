interface ErrorEmitter {
  on(event: 'error', listener: (error: NodeJS.ErrnoException) => void): unknown;
}

/**
 * Keeps a closed standard stream from crashing the host. Under `./dev.sh` the host's stdout and stderr are pipes into the terminal and the log file, and when the reader goes away, for example at Ctrl+C, the next `console.info` fails with `EPIPE`. Node reports that as an `error` event on the stream, and with no listener Electron shows an "Uncaught Exception" dialog. Losing a log line is the right outcome, so `EPIPE` is dropped. Every other stream error is thrown again, which is what happened before a listener existed.
 */
export function ignoreBrokenStandardStreams(streams: ErrorEmitter[] = [process.stdout, process.stderr]): void {
  for (const stream of streams) {
    stream.on('error', (error) => {
      if (error.code === 'EPIPE') return;
      throw error;
    });
  }
}
