import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  allowsLocalPreviewNavigation,
  ConsoleEvidence,
  parseLocalWebPreviewRequest,
  previewContentType,
  previewFileUrl,
  previewInitConfig,
  previewScreenshotsDirectory,
  previewWindowTitle,
  resolvePreviewFilePath,
  staticPreviewSource,
  stopSessionRoute,
} from './localWebPreviewLogic';
import { PreviewFolderRegistry } from './localWebPreviewProtocol';

describe('parseLocalWebPreviewRequest', () => {
  it('requires the four identifying strings and keeps only string optionals', () => {
    expect(parseLocalWebPreviewRequest({ mode: 'static', targetUrl: 'file:///a.html', artifactId: 'a' })).toBeNull();
    expect(
      parseLocalWebPreviewRequest({ mode: 'static', targetUrl: 'file:///a.html', artifactId: 'a', agentTaskId: 't', rootTaskId: 5, displayName: 'A' }),
    ).toEqual({ mode: 'static', targetUrl: 'file:///a.html', artifactId: 'a', agentTaskId: 't', displayName: 'A' });
  });
});

describe('allowsLocalPreviewNavigation', () => {
  it('confines static previews to the preview scheme and dev servers to loopback HTTP', () => {
    expect(allowsLocalPreviewNavigation('basil-preview-file://abc/index.html', 'static')).toBe(true);
    expect(allowsLocalPreviewNavigation('basil-preview-file://abc/index.html', 'devServer')).toBe(false);
    expect(allowsLocalPreviewNavigation('http://127.0.0.1:5173/', 'devServer')).toBe(true);
    expect(allowsLocalPreviewNavigation('http://127.0.0.1:5173/', 'static')).toBe(false);
    expect(allowsLocalPreviewNavigation('http://localhost:5173/', 'devServer')).toBe(false);
    expect(allowsLocalPreviewNavigation('https://127.0.0.1/', 'devServer')).toBe(false);
    expect(allowsLocalPreviewNavigation('not a url', 'static')).toBe(false);
  });
});

describe('previewWindowTitle', () => {
  it('prefers the display name, then the decoded last path component', () => {
    expect(previewWindowTitle({ displayName: 'Report', targetUrl: 'file:///x/a.html' })).toBe('Report');
    expect(previewWindowTitle({ targetUrl: 'file:///x/my%20page.html' })).toBe('my page.html');
    expect(previewWindowTitle({ targetUrl: '::bad::' })).toBe('Local Web Preview');
  });
});

describe('static preview files', () => {
  it('maps a file target to its folder and an encoded in-scheme URL', () => {
    const source = staticPreviewSource({ mode: 'static', targetUrl: pathToFileURL('/tmp/site/my page.html').toString() });
    expect(source).toEqual({ directory: '/tmp/site', filename: 'my page.html' });
    expect(previewFileUrl('abc', source!.filename)).toBe('basil-preview-file://abc/my%20page.html');
    expect(staticPreviewSource({ mode: 'devServer', targetUrl: 'file:///tmp/a.html' })).toBeNull();
    expect(staticPreviewSource({ mode: 'static', targetUrl: 'http://127.0.0.1/' })).toBeNull();
  });

  it('keeps resolved paths inside the allowed folder', () => {
    expect(resolvePreviewFilePath('/tmp/site', '/css/app.css')).toBe('/tmp/site/css/app.css');
    expect(resolvePreviewFilePath('/tmp/site', '/../secret.txt')).toBeNull();
    expect(resolvePreviewFilePath('/tmp/site', '/%2e%2e/secret.txt')).toBeNull();
    expect(resolvePreviewFilePath('/tmp/site', '/a%00.html')).toBeNull();
    expect(resolvePreviewFilePath('/tmp/site', '/%E0%A4%A')).toBeNull();
  });

  it('labels content types as Swift does, always with charset', () => {
    expect(previewContentType('/a/index.HTML')).toBe('text/html; charset=utf-8');
    expect(previewContentType('/a/app.mjs')).toBe('text/javascript; charset=utf-8');
    expect(previewContentType('/a/font.woff2')).toBe('application/octet-stream; charset=utf-8');
  });

  it('serves only the registered folder through its host', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'basil-preview-'));
    mkdirSync(path.join(root, 'site'));
    writeFileSync(path.join(root, 'site', 'index.html'), '<p>hi</p>');
    writeFileSync(path.join(root, 'secret.txt'), 'secret');
    const registry = new PreviewFolderRegistry();
    const host = registry.register(path.join(root, 'site'));
    const ok = await registry.respond(`basil-preview-file://${host}/index.html`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(ok.headers.get('access-control-allow-origin')).toBe('*');
    expect(await ok.text()).toBe('<p>hi</p>');
    expect((await registry.respond(`basil-preview-file://${host}/%2e%2e/secret.txt`)).status).toBe(404);
    expect((await registry.respond('basil-preview-file://unknown/index.html')).status).toBe(404);
    expect((await registry.respond(`basil-preview-file://${host}/missing.html`)).status).toBe(404);
    registry.release(host);
    expect((await registry.respond(`basil-preview-file://${host}/index.html`)).status).toBe(404);
  });
});

describe('previewInitConfig', () => {
  it('includes only non-empty optionals and the backend socket', () => {
    const config = previewInitConfig(
      { mode: 'devServer', targetUrl: 'http://127.0.0.1:5173/', artifactId: 'a', agentTaskId: 't', rootTaskId: '', sessionId: 's' },
      null,
      8123,
      { primary: '#000' },
      { fontFamily: 'Helvetica-Light' },
    );
    expect(config).toEqual({
      mode: 'devServer',
      targetUrl: 'http://127.0.0.1:5173/',
      artifactId: 'a',
      agentTaskId: 't',
      theme: { primary: '#000' },
      fonts: { fontFamily: 'Helvetica-Light' },
      sessionId: 's',
      port: 8123,
      wsUrl: 'ws://localhost:8123/ws',
    });
  });
});

describe('ConsoleEvidence', () => {
  it('formats lines and stops at 200 messages', () => {
    const evidence = new ConsoleEvidence();
    expect(evidence.append('warn', 'careful')).toBe(true);
    expect(evidence.text).toBe('[WARN] careful\n');
    for (let index = 0; index < 250; index += 1) evidence.append('log', 'x');
    expect(evidence.text.split('\n').filter(Boolean)).toHaveLength(200);
  });

  it('drops a line that would pass 8,000 characters but keeps later short ones', () => {
    const evidence = new ConsoleEvidence();
    evidence.append('log', 'a'.repeat(7980));
    expect(evidence.append('log', 'b'.repeat(40))).toBe(false);
    expect(evidence.append('log', 'c')).toBe(true);
    expect(evidence.text.length).toBeLessThanOrEqual(8000);
  });
});

describe('paths and routes', () => {
  it('stores screenshots under the data folder', () => {
    expect(previewScreenshotsDirectory({ BASIL_DATA_DIR: '/data' }, '/home/u')).toBe('/data/local_web_preview/screenshots');
    expect(previewScreenshotsDirectory({}, '/home/u')).toBe('/home/u/.basil/data/local_web_preview/screenshots');
  });

  it('stops a session on the agent task artifact route', () => {
    expect(stopSessionRoute('t 1', 'a', 's')).toBe('/api/v1/agent-tasks/t%201/artifacts/a/local-preview/sessions/s/stop');
  });
});
