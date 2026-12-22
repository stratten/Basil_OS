import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  backendDiagnosticEnvironment,
  FALLBACK_ISSUE_URL,
  fileManagerName,
  issueUrlToOpen,
  makeProblemReportBody,
  operatingSystemLabel,
  problemReportEmailBody,
  thisMachine,
  parseProblemReportResult,
  problemReportMailtoUrl,
  pruneOldDiagnosticLogs,
  SUPPORT_EMAIL_ADDRESS,
} from './diagnostics';
import { setupAssistantFlags } from '../settingsBridges/homeSettingsPanel';
import { parseApiReasoningModelGroups, parseLocalReasoningModels, parseReasoningModelSettings, resolveSelectedModelId } from '../settingsBridges/reasoningDefaultsModel';

describe('diagnostics', () => {
  it('sets the backend logging flag only while logging is on', () => {
    expect(backendDiagnosticEnvironment({ A: '1' }, true)).toEqual({ A: '1', BASIL_DESKTOP_DEBUG_LOGGING: '1' });
    expect(backendDiagnosticEnvironment({ A: '1', BASIL_DESKTOP_DEBUG_LOGGING: '1' }, false)).toEqual({ A: '1' });
  });

  it('prunes only old Basil log files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-logs-'));
    const old = Date.now() - 20 * 86_400_000;
    for (const name of ['Basil_old.log', 'Basil_new.log', 'Other.log']) fs.writeFileSync(path.join(dir, name), 'x');
    fs.utimesSync(path.join(dir, 'Basil_old.log'), old / 1000, old / 1000);
    fs.utimesSync(path.join(dir, 'Other.log'), old / 1000, old / 1000);
    expect(pruneOldDiagnosticLogs(dir)).toBe(1);
    expect(fs.readdirSync(dir).sort()).toEqual(['Basil_new.log', 'Other.log']);
    expect(pruneOldDiagnosticLogs(path.join(dir, 'missing'))).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('builds the report body and trims empty detail', () => {
    expect(makeProblemReportBody('menu_bar', '  ', '1.2.3', 'macOS 15')).toEqual({ source: 'menu_bar', detail: null, app_version: '1.2.3', macos_version: 'macOS 15' });
    expect(makeProblemReportBody('settings_home', ' broke ', '1', 'm').detail).toBe('broke');
  });

  it('opens only the expected GitHub issue page', () => {
    const good = 'https://github.com/stratten/Basil_OS/issues/new?title=x';
    expect(issueUrlToOpen({ bundlePath: '/b', issueUrl: good, logExcerptAvailable: true })).toBe(good);
    expect(issueUrlToOpen({ bundlePath: '/b', issueUrl: 'https://evil.example/stratten/Basil_OS/issues/new', logExcerptAvailable: true })).toBe(FALLBACK_ISSUE_URL);
    expect(issueUrlToOpen({ bundlePath: '/b', issueUrl: 'not a url', logExcerptAvailable: true })).toBe(FALLBACK_ISSUE_URL);
    expect(issueUrlToOpen(null)).toBe(FALLBACK_ISSUE_URL);
  });

  it('parses the report result strictly', () => {
    expect(parseProblemReportResult({ bundle_path: '/b', issue_url: 'u', log_excerpt_available: false })).toEqual({ bundlePath: '/b', issueUrl: 'u', logExcerptAvailable: false });
    expect(parseProblemReportResult({ bundle_path: '/b' })).toBeNull();
    expect(parseProblemReportResult(null)).toBeNull();
  });

  it('names the file manager, the machine, and the system for each platform', () => {
    expect(['darwin', 'win32', 'linux'].map((platform) => fileManagerName(platform as NodeJS.Platform))).toEqual(['Finder', 'File Explorer', 'Files']);
    expect(['darwin', 'win32', 'linux'].map((platform) => thisMachine(platform as NodeJS.Platform))).toEqual(['this Mac', 'this computer', 'this computer']);
    expect(operatingSystemLabel('darwin', '15.1')).toBe('macOS 15.1');
    expect(operatingSystemLabel('win32', '10.0.22631')).toBe('Windows 10.0.22631');
    expect(operatingSystemLabel('linux', '6.8.0')).toBe('Linux 6.8.0');
  });

  it('tells a Linux reporter to attach the bundle from Files, not Finder', () => {
    const body = makeProblemReportBody('menu_bar', null, '1.0', 'Linux 6.8.0');
    const text = problemReportEmailBody(body, 'bundle.zip', 'linux');
    expect(text).toContain('System: Linux 6.8.0');
    expect(text).toContain('attach bundle.zip from the Files window');
    expect(text).not.toContain('Finder');
    expect(problemReportEmailBody(body, 'bundle.zip', 'darwin')).toContain('from the Finder window');
  });

  it('addresses the email to support', () => {
    const url = problemReportMailtoUrl(makeProblemReportBody('menu_bar', 'a & b', '1.0', 'macOS'), 'bundle.zip');
    expect(url.startsWith(`mailto:${SUPPORT_EMAIL_ADDRESS}?subject=`)).toBe(true);
    expect(url).not.toContain(' ');
    expect(url).not.toContain('a & b');
  });
});

describe('setup assistant flags', () => {
  it('never reports a pending setup as complete', () => {
    expect(setupAssistantFlags({ state: { pending_setup_assistant: true, completed: true } })).toEqual({ pending: true, completed: false });
    expect(setupAssistantFlags({ state: { completed: true } })).toEqual({ pending: false, completed: true });
    expect(setupAssistantFlags(null)).toEqual({ pending: false, completed: false });
  });
});

describe('reasoning defaults parsing', () => {
  const settings = {
    persistence_duration: 300,
    vision_model: 'v',
    language_model: 'l',
    reasoning_model: 'r',
    transcription_model: 't',
    use_api_models: true,
    close_assistant_session_on_insert: false,
    use_region_selection: false,
    assistant_output_paste_mode: 'auto',
  };

  it('requires the fields Swift requires', () => {
    expect(parseReasoningModelSettings({ settings }).reasoning_model).toBe('r');
    expect(() => parseReasoningModelSettings({ settings: { ...settings, reasoning_model: 3 } })).toThrow('reasoning_model');
    expect(() => parseReasoningModelSettings({ settings: { ...settings, assistant_output_paste_mode: 'sometimes' } })).toThrow('assistant_output_paste_mode');
  });

  it('lists valid local reasoning models sorted by name', () => {
    const models = parseLocalReasoningModels({
      llm: {
        variants: {
          b: { model_id: 'b', name: 'Beta', valid: true, capabilities: ['reasoning'] },
          a: { model_id: 'a', name: 'Alpha', valid: true, capabilities: ['reasoning'] },
          c: { model_id: 'c', name: 'Gamma', valid: false, capabilities: ['reasoning'] },
          d: { model_id: 'd', name: 'Delta', valid: true, capabilities: ['vision'] },
        },
      },
    });
    expect(models.map((m) => m.id)).toEqual(['a', 'b']);
    expect(models[0].provider).toBe('llm');
  });

  it('splits API models from custom models', () => {
    const groups = parseApiReasoningModelGroups({
      models: [
        { id: 'x', name: 'X', display_name: 'X', provider: 'openai', is_api_model: true },
        { id: 'y', name: 'Y', display_name: 'Y', provider: 'custom', is_api_model: true },
        { id: 'z', name: 'Z', display_name: 'Z', provider: 'local', is_api_model: false },
        { id: 'bad' },
      ],
    });
    expect(groups.apiModels.map((m) => m.id)).toEqual(['x']);
    expect(groups.customModels.map((m) => m.id)).toEqual(['y']);
  });

  it('keeps an offered selection and otherwise falls back', () => {
    const local = [{ id: 'l1', name: 'L', displayName: 'L', provider: 'llm', isApiModel: false }];
    const api = [{ id: 'a1', name: 'A', displayName: 'A', provider: 'openai', isApiModel: true }];
    expect(resolveSelectedModelId('l1', true, local, api, [])).toBe('l1');
    expect(resolveSelectedModelId('a1', false, local, api, [])).toBe('l1');
    expect(resolveSelectedModelId('gone', true, local, api, [])).toBe('a1');
    expect(resolveSelectedModelId('gone', false, [], api, [])).toBe('');
  });
});
