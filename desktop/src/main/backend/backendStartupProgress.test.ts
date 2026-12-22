import { describe, expect, it } from 'vitest';
import { assessStartupProgress, parseStartupProgress, progressBelongsToLaunch, startFailureMessage } from './backendStartupProgress';

const record = (fields: Record<string, string>) => Object.entries(fields).map(([key, value]) => `${key}=${value}`).join('\n') + '\n';

describe('parseStartupProgress', () => {
  it('reads every field', () => {
    const progress = parseStartupProgress(record({ schema: '1', state: 'starting', phase: 'Opening databases', detail: 'Migrating', pid: '4242', started_at: '1000.5', phase_started_at: '1010', updated_at: '1012.25' }));
    expect(progress).toEqual({ state: 'starting', phase: 'Opening databases', detail: 'Migrating', pid: 4242, startedAt: 1000.5, phaseStartedAt: 1010, updatedAt: 1012.25 });
  });

  it('keeps an equals sign inside a value and defaults the phase start to the start', () => {
    const progress = parseStartupProgress(record({ state: 'failed', detail: 'a=b', started_at: '5', updated_at: '6' }));
    expect(progress?.detail).toBe('a=b');
    expect(progress?.phaseStartedAt).toBe(5);
  });

  it('rejects an empty, unknown-state or incomplete record', () => {
    expect(parseStartupProgress('')).toBeNull();
    expect(parseStartupProgress(record({ state: 'exploded', started_at: '1', updated_at: '1' }))).toBeNull();
    expect(parseStartupProgress(record({ state: 'starting', started_at: '1' }))).toBeNull();
    expect(parseStartupProgress(record({ state: 'starting', started_at: 'soon', updated_at: '1' }))).toBeNull();
    expect(parseStartupProgress('Starting Basil...')).toBeNull();
  });

  it('accepts Windows line endings', () => {
    expect(parseStartupProgress('state=ready\r\nstarted_at=1\r\nupdated_at=2\r\n')?.state).toBe('ready');
  });
});

describe('progressBelongsToLaunch', () => {
  const progress = parseStartupProgress(record({ state: 'starting', started_at: '100', updated_at: '100' }))!;
  it('counts a record that began within the slack before the launch', () => {
    expect(progressBelongsToLaunch(progress, 101.9)).toBe(true);
    expect(progressBelongsToLaunch(progress, 102)).toBe(true);
    expect(progressBelongsToLaunch(progress, 102.1)).toBe(false);
  });
});

describe('assessStartupProgress', () => {
  const at = (fields: Record<string, string>) => parseStartupProgress(record({ started_at: '1000', updated_at: '1000', ...fields }));

  it('ignores a missing record and one left over from an earlier run', () => {
    expect(assessStartupProgress(null, 1000, 1001)).toEqual({ kind: 'none' });
    expect(assessStartupProgress(at({ state: 'failed', started_at: '500' }), 1000, 1001)).toEqual({ kind: 'none' });
  });

  it('shows the step while the heartbeat is fresh', () => {
    expect(assessStartupProgress(at({ state: 'starting', phase: 'Loading models', updated_at: '1030' }), 1000, 1060)).toEqual({ kind: 'starting', message: 'Starting Basil. Loading models' });
    expect(assessStartupProgress(at({ state: 'starting', updated_at: '1030' }), 1000, 1060)).toEqual({ kind: 'starting', message: 'Starting Basil...' });
  });

  it('fails when the heartbeat is a minute old', () => {
    expect(assessStartupProgress(at({ state: 'starting', phase: 'Loading models', updated_at: '1000' }), 1000, 1059.9).kind).toBe('starting');
    expect(assessStartupProgress(at({ state: 'starting', phase: 'Loading models', updated_at: '1000' }), 1000, 1060)).toEqual({ kind: 'failed', reason: "the backend stopped responding during 'Loading models'" });
  });

  it('fails with the backend reason when it reports a failure', () => {
    expect(assessStartupProgress(at({ state: 'failed', phase: 'Opening databases', detail: 'disk is full' }), 1000, 1001)).toEqual({ kind: 'failed', reason: "the backend reported a failure during 'Opening databases': disk is full" });
    expect(assessStartupProgress(at({ state: 'failed' }), 1000, 1001)).toEqual({ kind: 'failed', reason: 'the backend reported a failure during startup' });
  });

  it('reports nothing once the backend is ready', () => {
    expect(assessStartupProgress(at({ state: 'ready' }), 1000, 5000)).toEqual({ kind: 'none' });
  });
});

describe('startFailureMessage', () => {
  it('names the reason and says the window can be closed', () => {
    expect(startFailureMessage('the backend exited')).toBe('Basil could not start its backend: the backend exited. You can close this window.');
  });
});
