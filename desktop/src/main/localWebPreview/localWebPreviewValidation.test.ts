import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { rendererDiagnosticScript, validationLocalServerFixture, validationStaticFixture, writeValidationEvidence } from './localWebPreviewValidation';

const sessionRoot = () => mkdtempSync(path.join(os.tmpdir(), 'basil-preview-validation-'));
const readEvidence = (root: string) => JSON.parse(readFileSync(path.join(root, 'local-web-preview-evidence.json'), 'utf-8'));

describe('writeValidationEvidence', () => {
  it('keys entries by agent task and keeps the other windows entries', () => {
    const root = sessionRoot();
    const now = new Date('2026-12-17T10:00:00.123Z');
    writeValidationEvidence(root, { agentTaskID: 'validation-html-live', artifactID: 'validation-report', consoleEvidence: '[LOG] a\n', screenshotPath: '/tmp/a.png' }, now);
    writeValidationEvidence(root, { agentTaskID: 'validation-local-preview', artifactID: 'validation-index', consoleEvidence: '', sessionID: 's1', deniedReason: 'port busy' }, now);
    expect(readEvidence(root)).toEqual({
      'validation-html-live': { agentTaskID: 'validation-html-live', artifactID: 'validation-report', consoleEvidence: '[LOG] a\n', screenshotPath: '/tmp/a.png', updatedAt: '2026-12-17T10:00:00Z' },
      'validation-local-preview': { agentTaskID: 'validation-local-preview', artifactID: 'validation-index', consoleEvidence: '', deniedReason: 'port busy', sessionID: 's1', updatedAt: '2026-12-17T10:00:00Z' },
    });
  });

  it('replaces an unreadable file instead of failing', () => {
    const root = sessionRoot();
    writeFileSync(path.join(root, 'local-web-preview-evidence.json'), '[not json');
    writeValidationEvidence(root, { agentTaskID: 't', artifactID: 'a', consoleEvidence: '' });
    expect(Object.keys(readEvidence(root))).toEqual(['t']);
  });
});

describe('validation fixtures', () => {
  it('explains a missing session or fixture', () => {
    expect(validationStaticFixture(null)).toBe('The validation session is unavailable.');
    expect(validationStaticFixture(sessionRoot())).toBe('The HTML validation fixture is unavailable.');
    expect(validationLocalServerFixture(null)).toBe('The validation session is unavailable.');
    expect(validationLocalServerFixture(sessionRoot())).toBe('The local-server validation fixture is unavailable.');
  });

  it('builds the static and dev-server requests from the session fixtures', () => {
    const root = sessionRoot();
    const project = path.join(root, 'fixtures', 'documents', 'local-preview');
    mkdirSync(project, { recursive: true });
    writeFileSync(path.join(root, 'fixtures', 'documents', 'report.html'), '<p>report</p>');
    writeFileSync(path.join(project, 'index.html'), '<p>index</p>');
    writeFileSync(path.join(project, 'server.py'), 'print("serve")');
    expect(validationStaticFixture(root)).toEqual({
      mode: 'static',
      targetUrl: `file://${path.join(root, 'fixtures', 'documents', 'report.html')}`,
      artifactId: 'validation-report',
      agentTaskId: 'validation-html-live',
      displayName: 'report.html',
    });
    const server = validationLocalServerFixture(root);
    expect(typeof server === 'string' ? server : server.server).toEqual({ command: 'python3', args: ['server.py', '--host', '127.0.0.1', '--port', '43123'], cwd: project, port: 43123 });
    expect(typeof server === 'string' ? server : server.request.agentTaskId).toBe('validation-local-preview');
  });
});

describe('rendererDiagnosticScript', () => {
  it('embeds the stage safely and parses as a script', () => {
    const script = rendererDiagnosticScript('did"Finish');
    expect(script).toContain('const stage = "did\\"Finish";');
    expect(() => new Function(`return ${script.replace('await import(moduleScript.src);', 'void 0;')}`)).not.toThrow();
  });
});
