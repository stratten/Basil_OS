import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { ignoreBrokenStandardStreams } from './brokenPipeGuard';

function failure(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`write ${code}`), { code });
}

describe('ignoreBrokenStandardStreams', () => {
  it('drops EPIPE from every stream it is given', () => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    ignoreBrokenStandardStreams([stdout, stderr]);
    expect(() => stdout.emit('error', failure('EPIPE'))).not.toThrow();
    expect(() => stderr.emit('error', failure('EPIPE'))).not.toThrow();
  });

  it('still throws any other stream error', () => {
    const stdout = new EventEmitter();
    ignoreBrokenStandardStreams([stdout]);
    expect(() => stdout.emit('error', failure('ENOSPC'))).toThrow('write ENOSPC');
  });

  it('is what keeps a write to a closed pipe from becoming an unhandled error', () => {
    const stream = new EventEmitter();
    expect(() => stream.emit('error', failure('EPIPE'))).toThrow('write EPIPE');
    ignoreBrokenStandardStreams([stream]);
    expect(() => stream.emit('error', failure('EPIPE'))).not.toThrow();
  });
});
