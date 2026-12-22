import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { LocalWebPreviewRequest } from './localWebPreviewLogic';

export const VALIDATION_EVIDENCE_FILENAME = 'local-web-preview-evidence.json';
export const VALIDATION_HTML_FEEDBACK = 'Validate the current rendered HTML state and retain the automatic screenshot as reference.';
export const VALIDATION_SERVER_FEEDBACK = 'Validate the current server-preview lifecycle state and retain the automatic screenshot as reference.';

export interface ValidationEvidenceEntry {
  agentTaskID: string;
  artifactID: string;
  consoleEvidence: string;
  sessionID?: string;
  deniedReason?: string;
  screenshotPath?: string;
}

export interface ValidationServerStart {
  command: string;
  args: string[];
  cwd: string;
  port: number;
}

/** `persistValidationEvidence()`: one session-wide file keyed by agent task, so a later window never overwrites an earlier window's screenshot and console evidence. */
export function writeValidationEvidence(sessionRoot: string, entry: ValidationEvidenceEntry, now: Date = new Date()): void {
  const evidencePath = path.join(sessionRoot, VALIDATION_EVIDENCE_FILENAME);
  let document: Record<string, unknown> = {};
  try {
    const existing: unknown = JSON.parse(fs.readFileSync(evidencePath, 'utf-8'));
    if (existing && typeof existing === 'object' && !Array.isArray(existing)) document = existing as Record<string, unknown>;
  } catch {
    // A missing or unreadable file starts a new document, as Swift's `try?` does.
  }
  document[entry.agentTaskID] = sortedKeys({ ...entry, updatedAt: now.toISOString().replace(/\.\d{3}Z$/, 'Z') });
  const temporaryPath = `${evidencePath}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(sortedKeys(document)));
    fs.renameSync(temporaryPath, evidencePath);
  } catch {
    // Evidence is best effort, as Swift's `try? data.write` is.
  }
}

function sortedKeys(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
}

/** `recordRendererDiagnostics(stage:)`: the page's load state, then whether its module script fetches and imports. Resolves to the lines to record. */
export function rendererDiagnosticScript(stage: string): string {
  return `(async () => {
  const stage = ${JSON.stringify(stage)};
  const moduleScript = document.querySelector('script[type="module"]');
  const snapshot = {
    readyState: document.readyState,
    location: window.location.href,
    bridgeType: typeof window.basilLocalWebPreview,
    moduleScript: moduleScript?.src ?? null,
    resources: performance.getEntriesByType('resource').slice(-30).map((entry) => entry.name)
  };
  const lines = ['Renderer diagnostic at ' + stage + ': ' + JSON.stringify(snapshot)];
  if (!moduleScript?.src) return lines;
  try {
    const response = await fetch(moduleScript.src);
    const text = await response.text();
    lines.push('Module fetch diagnostic: ' + JSON.stringify({ status: response.status, contentType: response.headers.get('content-type'), bytes: text.length }));
  } catch (error) {
    lines.push('Module fetch diagnostic failed: ' + String(error));
  }
  try {
    await import(moduleScript.src);
    lines.push('Module import diagnostic: succeeded');
  } catch (error) {
    lines.push('Module import diagnostic failed: ' + (error?.stack || String(error)));
  }
  return lines;
})()`;
}

/** `submitValidationHTMLPreviewFeedback` and the HTML fixture menu item: `fixtures/documents/report.html` as a static preview, or the reason it is unavailable. */
export function validationStaticFixture(sessionRoot: string | null): LocalWebPreviewRequest | string {
  if (!sessionRoot) return 'The validation session is unavailable.';
  const htmlPath = path.join(sessionRoot, 'fixtures', 'documents', 'report.html');
  if (!fs.existsSync(htmlPath)) return 'The HTML validation fixture is unavailable.';
  return { mode: 'static', targetUrl: pathToFileURL(htmlPath).href, artifactId: 'validation-report', agentTaskId: 'validation-html-live', displayName: 'report.html' };
}

/** `openValidationLocalServerPreview`: the `local-preview` project as a dev-server preview, with the server it starts, or the reason it is unavailable. */
export function validationLocalServerFixture(sessionRoot: string | null): { request: LocalWebPreviewRequest; server: ValidationServerStart } | string {
  if (!sessionRoot) return 'The validation session is unavailable.';
  const projectPath = path.join(sessionRoot, 'fixtures', 'documents', 'local-preview');
  const htmlPath = path.join(projectPath, 'index.html');
  if (!fs.existsSync(htmlPath) || !fs.existsSync(path.join(projectPath, 'server.py'))) return 'The local-server validation fixture is unavailable.';
  return {
    request: { mode: 'devServer', targetUrl: pathToFileURL(htmlPath).href, artifactId: 'validation-index', agentTaskId: 'validation-local-preview', displayName: 'index.html' },
    server: { command: 'python3', args: ['server.py', '--host', '127.0.0.1', '--port', '43123'], cwd: projectPath, port: 43123 },
  };
}
