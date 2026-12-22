// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FilePreviewInitMessage } from '../types';
import type { FilePreviewPayload } from '../services/bridge';

const bridgeMocks = vi.hoisted(() => ({
  closeWidget: vi.fn(),
  minimizeWidget: vi.fn(),
  openContainingFolder: vi.fn(),
  openExternalUrl: vi.fn(),
  openFile: vi.fn(),
  previewFile: vi.fn(),
  clearFilePreview: vi.fn(),
  registerFilePreviewInitHandler: vi.fn(),
  registerFilePreviewUpdateHandler: vi.fn(() => () => {}),
  registerThemeHandler: vi.fn(),
  reportFilePreviewChromeHeight: vi.fn(),
  reportWidgetHeaderDragGeometry: vi.fn(),
  toggleFilePreviewCollapse: vi.fn(),
  setWindowPinned: vi.fn(),
  registerValidationManagedHistoryRestoreHandler: vi.fn(() => () => {}),
  agentTaskArtifactPreviewTransport: {},
  buildInlineStaticPreviewUrl: vi.fn((path: string) => `http://127.0.0.1/preview${path}`),
}));

const apiMocks = vi.hoisted(() => ({
  setBaseUrl: vi.fn(),
  getBaseUrl: vi.fn(() => ''),
  getAgentTaskDetail: vi.fn(),
  listArtifactRevisions: vi.fn(),
  getArtifactRevision: vi.fn(),
}));

const managedHistoryMocks = vi.hoisted(() => ({
  listManagedFileVersions: vi.fn().mockResolvedValue([]),
  getManagedFileVersionContent: vi.fn(),
  restoreManagedFileVersion: vi.fn(),
}));

vi.mock('../services/bridge', () => bridgeMocks);
vi.mock('../services/api', () => apiMocks);
vi.mock('./artifacts/managedHistory/managedHistoryApi', () => managedHistoryMocks);

import FilePreviewApp from './FilePreviewApp';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function payload(
  kind: FilePreviewPayload['kind'],
  content?: string,
  error?: string,
): FilePreviewPayload {
  const value: FilePreviewPayload = {
    requestId: 'file-preview-test',
    path: '/private/reports/résumé-東京.md',
    name: 'résumé-東京.md',
    kind,
  };
  if (content !== undefined) value.content = content;
  if (error !== undefined) value.error = error;
  return value;
}

async function renderPreview(filePreviewPayload: FilePreviewPayload) {
  bridgeMocks.previewFile.mockResolvedValueOnce(filePreviewPayload);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(<FilePreviewApp />);
  });

  const calls = bridgeMocks.registerFilePreviewInitHandler.mock.calls as Array<[(config: FilePreviewInitMessage) => void]>;
  const handler = calls[calls.length - 1]?.[0];
  if (!handler) throw new Error('Expected preview-init handler registration.');

  await act(async () => {
    handler({ path: filePreviewPayload.path });
    await Promise.resolve();
  });

  return {
    container,
    cleanup: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  managedHistoryMocks.listManagedFileVersions.mockResolvedValue([]);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FilePreviewApp live appearance', () => {
  it('applies the init theme, finish, and text size, then follows live appearance edits', async () => {
    const { cleanup } = await renderPreview(payload('text', 'hello'));
    try {
      const initCalls = bridgeMocks.registerFilePreviewInitHandler.mock.calls as Array<[(config: FilePreviewInitMessage) => void]>;
      const initHandler = initCalls[initCalls.length - 1][0];
      bridgeMocks.previewFile.mockResolvedValueOnce(payload('text', 'hello'));
      await act(async () => {
        initHandler({
          path: '/tmp/a.txt',
          theme: { backgroundPrimary: '#102030', primary: '#3366cc', secondary: '#668899', textPrimary: '#f0f0f0', textScale: 1.25 } as never,
          fonts: { fontFamily: 'Menlo', fontFamilyMedium: 'Menlo', fontFamilyBold: 'Menlo-Bold' },
        });
        await Promise.resolve();
      });
      const style = document.documentElement.style;
      expect(style.getPropertyValue('--text-scale')).toBe('1.25');
      expect(style.getPropertyValue('--font-family-light')).toContain("'Menlo'");

      const themeCalls = bridgeMocks.registerThemeHandler.mock.calls as Array<[(theme: never, fonts: never) => void]>;
      const themeHandler = themeCalls[themeCalls.length - 1][0];
      act(() => {
        themeHandler(
          { backgroundPrimary: '#ffffff', primary: '#0000ff', secondary: '#445566', textPrimary: '#000000', textScale: 1.4 } as never,
          { fontFamily: 'Avenir-Light', fontFamilyMedium: 'Avenir', fontFamilyBold: 'Avenir-Bold' } as never,
        );
      });
      expect(style.getPropertyValue('--text-scale')).toBe('1.4');
      expect(style.getPropertyValue('--font-family-light')).toContain("'Avenir-Light'");
      expect(style.getPropertyValue('--background-primary')).toBe('#ffffff');
    } finally {
      cleanup();
    }
  });
});

describe('FilePreviewApp presentation policy', () => {
  it('keeps the existing initial loading label and body before native initialization', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(<FilePreviewApp />);
      });

      expect(container.textContent).toContain('Loading Preview');
      expect(container.textContent).toContain('Loading preview...');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('keeps Markdown payloads on the existing Markdown renderer branch', async () => {
    const view = await renderPreview(payload('markdown', '# Overview'));

    try {
      expect(view.container.textContent).toContain('Markdown Preview');
      expect(view.container.textContent).toContain('Overview');
      expect(view.container.querySelector('.file-preview-window-markdown')).not.toBeNull();
      expect(view.container.querySelector('.file-preview-window-source')).toBeNull();
    } finally {
      view.cleanup();
    }
  });

  it('opens a CSV file as a table with a Table and Source choice', async () => {
    const csv = { ...payload('csv', 'name,city\nAda,Paris\nGrace,Paris\n'), path: '/tmp/people.csv', name: 'people.csv' };
    const view = await renderPreview(csv);

    try {
      expect(view.container.textContent).toContain('CSV Preview');
      expect(Array.from(view.container.querySelectorAll('.csv-table thead th[scope="col"]:not(.csv-table-corner)')).map(node => node.textContent)).toEqual(['name', 'city']);
      expect(view.container.querySelectorAll('.csv-table tbody tr')).toHaveLength(2);
      expect(view.container.querySelector('.file-preview-window-source')).toBeNull();
      expect(view.container.querySelector('.artifact-review-mode.is-active')?.textContent).toBe('Table');
      expect(Array.from(view.container.querySelectorAll('.artifact-review-mode')).map(node => node.textContent)).toEqual(['Table', 'Source']);

      const sourceButton = Array.from(view.container.querySelectorAll('.artifact-review-mode')).find(node => node.textContent === 'Source') as HTMLButtonElement;
      act(() => sourceButton.click());
      expect(view.container.querySelector('.file-preview-window-source')?.textContent).toBe('name,city\nAda,Paris\nGrace,Paris\n');
    } finally {
      view.cleanup();
    }
  });

  it('updates the current preview when native reports a matching file revision', async () => {
    const view = await renderPreview({
      ...payload('text', 'First revision'),
      requestId: 'preview-revision',
    });

    try {
      const updateHandlerCalls = bridgeMocks.registerFilePreviewUpdateHandler.mock.calls as unknown as Array<[(update: unknown) => void]>;
      const updateHandler = updateHandlerCalls[updateHandlerCalls.length - 1]?.[0];
      expect(typeof updateHandler).toBe('function');
      if (!updateHandler) throw new Error('Expected the native preview update handler to be registered.');

      act(() => {
        updateHandler({
          ...payload('text', 'Second revision'),
          requestId: 'preview-revision',
        });
      });

      expect(view.container.querySelector('.file-preview-window-source code')?.textContent).toBe('Second revision');
      expect(bridgeMocks.previewFile).toHaveBeenCalledTimes(1);
    } finally {
      view.cleanup();
    }
  });

  it.each(['text', 'code', 'htmlSource'] as const)('keeps %s payloads escaped in the source branch', async (kind) => {
    const view = await renderPreview(payload(kind, '<draft & safely>'));

    try {
      expect(view.container.querySelector('.file-preview-window-source code')?.textContent).toBe('<draft & safely>');
      expect(view.container.querySelector('.file-preview-window-source draft')).toBeNull();
      expect(view.container.querySelector('.file-preview-window-markdown')).toBeNull();
    } finally {
      view.cleanup();
    }
  });

  it('keeps the native PDF placeholder branch', async () => {
    const view = await renderPreview(payload('pdf'));

    try {
      expect(view.container.textContent).toContain('PDF Preview');
      expect(view.container.querySelector('.file-preview-window-pdf-placeholder')).not.toBeNull();
    } finally {
      view.cleanup();
    }
  });

  it('renders an image payload as a scaled image and never requests text version history', async () => {
    const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const view = await renderPreview({
      requestId: 'file-preview-image',
      path: '/private/reports/chart.png',
      name: 'chart.png',
      kind: 'image',
      dataUrl,
    });

    try {
      expect(view.container.textContent).toContain('Image Preview');
      const image = view.container.querySelector<HTMLImageElement>('.file-preview-window-image');
      expect(image?.getAttribute('src')).toBe(dataUrl);
      expect(image?.getAttribute('alt')).toBe('chart.png');
      expect(view.container.querySelector('.file-preview-window-source')).toBeNull();
      expect(managedHistoryMocks.listManagedFileVersions).not.toHaveBeenCalled();
    } finally {
      view.cleanup();
    }
  });

  it('swaps the image when native reports a matching update', async () => {
    const view = await renderPreview({
      requestId: 'file-preview-image-live',
      path: '/private/reports/chart.png',
      name: 'chart.png',
      kind: 'image',
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    });

    try {
      const updateHandlerCalls = bridgeMocks.registerFilePreviewUpdateHandler.mock.calls as unknown as Array<[(update: FilePreviewPayload) => void]>;
      const updateHandler = updateHandlerCalls[updateHandlerCalls.length - 1]?.[0];
      if (!updateHandler) throw new Error('Expected the native preview update handler to be registered.');

      act(() => {
        updateHandler({
          requestId: 'file-preview-image-live',
          path: '/private/reports/chart.png',
          name: 'chart.png',
          kind: 'image',
          dataUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
        });
      });

      expect(view.container.querySelector('.file-preview-window-image')?.getAttribute('src')).toBe('data:image/gif;base64,R0lGODlhAQABAAAAACw=');
    } finally {
      view.cleanup();
    }
  });

  it('shows the native message for an image that is too large or cannot be decoded', async () => {
    const view = await renderPreview({
      requestId: 'file-preview-image-error',
      path: '/private/reports/huge.png',
      name: 'huge.png',
      kind: 'unsupported',
      error: 'This image is too large to preview here. Use Open File.',
    });

    try {
      expect(view.container.textContent).toContain('This image is too large to preview here. Use Open File.');
      expect(view.container.querySelector('.file-preview-window-image')).toBeNull();
    } finally {
      view.cleanup();
    }
  });

  it('keeps the unsupported fallback branch for a ready unsupported payload', async () => {
    const view = await renderPreview(payload('unsupported'));

    try {
      expect(view.container.textContent).toContain('This file type is not supported by the in-app preview.');
      expect(view.container.querySelector('.file-preview-window-source')).toBeNull();
    } finally {
      view.cleanup();
    }
  });

  it.each([
    'The file could not be found.',
    'Folders cannot be previewed here.',
    'The file could not be read as UTF-8 text.',
    'This file is too large to preview in the window.',
  ])('renders the native error message without reinterpretation: %s', async (error) => {
    const view = await renderPreview(payload('unsupported', undefined, error));

    try {
      expect(view.container.textContent).toContain(error);
      expect(view.container.textContent).not.toContain('This file type is not supported by the in-app preview.');
    } finally {
      view.cleanup();
    }
  });
});

function managedVersion(id: string, agentTaskId: string) {
  return {
    id,
    rootTaskId: 'root-1',
    agentTaskId,
    canonicalPath: '/private/reports/résumé-東京.md',
    operation: 'overwrite' as const,
    origin: 'model' as const,
    postImageSizeBytes: 10,
    restoresChangeId: null,
    createdAt: '2026-01-01T00:00:00Z',
    appliedAt: '2026-01-01T00:00:00Z',
  };
}

describe('FilePreviewApp managed version parity', () => {
  it('calls setBaseUrl when the init message carries a port, so managed-history HTTP calls can resolve', async () => {
    const view = await renderPreview(payload('markdown', '# Overview'));
    try {
      bridgeMocks.previewFile.mockResolvedValueOnce(payload('markdown', '# Overview'));
      const calls = bridgeMocks.registerFilePreviewInitHandler.mock.calls as Array<[(config: { path: string; port?: number }) => void]>;
      const handler = calls[calls.length - 1]?.[0];
      await act(async () => {
        handler?.({ path: '/private/reports/résumé-東京.md', port: 8123 });
        await Promise.resolve();
      });
      expect(apiMocks.setBaseUrl).toHaveBeenCalledWith(8123);
    } finally {
      view.cleanup();
    }
  });

  it('renders no version controls when the managed-history transport reports zero versions', async () => {
    managedHistoryMocks.listManagedFileVersions.mockResolvedValue([]);
    const view = await renderPreview(payload('markdown', '# Overview'));
    try {
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(view.container.querySelector('.artifact-review-version-select')).toBeNull();
    } finally {
      view.cleanup();
    }
  });

  it('renders the version dropdown without a restore button when opened without rootTaskId', async () => {
    managedHistoryMocks.listManagedFileVersions.mockResolvedValue([
      managedVersion('change-2', 'task-2'),
      managedVersion('change-1', 'task-1'),
    ]);
    managedHistoryMocks.getManagedFileVersionContent.mockImplementation((id: string) =>
      Promise.resolve({ changeId: id, canonicalPath: '/private/reports/résumé-東京.md', content: `content-${id}`, truncated: false, byteSize: 8 }));

    const view = await renderPreview(payload('markdown', '# Overview'));
    try {
      await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
      expect(view.container.querySelector('.artifact-review-version-select')).not.toBeNull();
      expect(view.container.querySelector('.artifact-review-restore')).toBeNull();
    } finally {
      view.cleanup();
    }
  });

  it('shows the restore button for a non-head selection when the init message carried a rootTaskId', async () => {
    managedHistoryMocks.listManagedFileVersions.mockResolvedValue([
      managedVersion('change-2', 'task-2'),
      managedVersion('change-1', 'task-1'),
    ]);
    managedHistoryMocks.getManagedFileVersionContent.mockImplementation((id: string) =>
      Promise.resolve({ changeId: id, canonicalPath: '/private/reports/résumé-東京.md', content: `content-${id}`, truncated: false, byteSize: 8 }));

    bridgeMocks.previewFile.mockResolvedValueOnce(payload('markdown', '# Overview'));
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => { root.render(<FilePreviewApp />); });
    const calls = bridgeMocks.registerFilePreviewInitHandler.mock.calls as Array<[(config: { path: string; rootTaskId?: string }) => void]>;
    const handler = calls[calls.length - 1]?.[0];
    await act(async () => {
      handler?.({ path: '/private/reports/résumé-東京.md', rootTaskId: 'root-1' });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    try {
      const select = container.querySelector('.artifact-review-version-select') as HTMLButtonElement | null;
      expect(select).not.toBeNull();
      act(() => { select!.click(); });
      const option = document.querySelectorAll<HTMLButtonElement>('.tokenized-select__option')[1];
      act(() => { option.click(); });
      expect(container.querySelector('.artifact-review-restore')).not.toBeNull();
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it('keeps stale content out of the body while the newly selected version is loading', async () => {
    let resolveSelectedContent: ((value: { changeId: string; canonicalPath: string; content: string; truncated: boolean; byteSize: number }) => void) | undefined;
    managedHistoryMocks.listManagedFileVersions.mockResolvedValue([
      managedVersion('change-2', 'task-2'),
      managedVersion('change-1', 'task-1'),
    ]);
    managedHistoryMocks.getManagedFileVersionContent.mockImplementation((id: string) => {
      if (id === 'change-2') {
        return Promise.resolve({ changeId: id, canonicalPath: '/private/reports/résumé-東京.md', content: 'current version', truncated: false, byteSize: 15 });
      }
      if (resolveSelectedContent) {
        return new Promise(resolve => { resolveSelectedContent = resolve; });
      }
      return Promise.resolve({ changeId: id, canonicalPath: '/private/reports/résumé-東京.md', content: 'older version', truncated: false, byteSize: 13 });
    });

    const view = await renderPreview(payload('text', 'disk version'));
    try {
      await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
      const select = view.container.querySelector('.artifact-review-version-select') as HTMLButtonElement;
      resolveSelectedContent = () => undefined;
      act(() => { select.click(); });
      const option = document.querySelectorAll<HTMLButtonElement>('.tokenized-select__option')[1];
      act(() => { option.click(); });
      const activeLayer = view.container.querySelector('.file-preview-window-body-layer[data-presence-phase="present"]');
      expect(activeLayer?.textContent).toContain('Loading selected version...');
      expect(activeLayer?.textContent).not.toContain('current version');
    } finally {
      view.cleanup();
    }
  });

  it('refreshes managed history after the native preview reports a matching file update', async () => {
    managedHistoryMocks.listManagedFileVersions
      .mockResolvedValueOnce([managedVersion('change-1', 'task-1')])
      .mockResolvedValueOnce([managedVersion('change-2', 'task-1'), managedVersion('change-1', 'task-1')]);
    managedHistoryMocks.getManagedFileVersionContent.mockImplementation((id: string) =>
      Promise.resolve({ changeId: id, canonicalPath: '/private/reports/résumé-東京.md', content: `content-${id}`, truncated: false, byteSize: 8 }));

    const view = await renderPreview({
      ...payload('text', 'first disk version'),
      requestId: 'preview-revision',
    });
    try {
      await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
      const updateHandlerCalls = bridgeMocks.registerFilePreviewUpdateHandler.mock.calls as unknown as Array<[(update: FilePreviewPayload) => void]>;
      const updateHandler = updateHandlerCalls[updateHandlerCalls.length - 1]?.[0];
      act(() => {
        updateHandler?.({
          ...payload('text', 'second disk version'),
          requestId: 'preview-revision',
        });
      });
      await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
      expect(managedHistoryMocks.listManagedFileVersions).toHaveBeenCalledTimes(2);
      expect(view.container.querySelector('.file-preview-window-body-layer[data-presence-phase="present"] .file-preview-window-source code')?.textContent).toBe('content-change-2');
    } finally {
      view.cleanup();
    }
  });
});

describe('FilePreviewApp task review parity', () => {
  const RS_PATH = '/Users/me/project/src/commands.rs';

  function rustPayload(kind: FilePreviewPayload['kind'] = 'unsupported'): FilePreviewPayload {
    return { requestId: 'rs-preview', path: RS_PATH, name: 'commands.rs', kind, content: kind === 'unsupported' ? undefined : 'fn main() {}' };
  }

  function taskDetail(files: unknown[] = [taskFile()]) {
    return { id: 'task-1', root_task_id: 'root-1', files, execution_timeline: [] };
  }

  function taskFile(overrides: Record<string, unknown> = {}) {
    return {
      name: 'commands.rs',
      path: RS_PATH,
      artifact: {
        artifact_id: 'artifact-rs',
        display_name: 'commands.rs',
        local_path: RS_PATH,
        artifact_kind: 'file',
        operation: 'update',
        lifecycle: 'verified',
        preview: { capability: 'unknown' },
        verification: { status: 'verified' },
        review: { revision: 2, revision_count: 2, kind: 'code', snapshot_status: 'available' },
        ...overrides,
      },
    };
  }

  async function openFromTask(nativePayload: FilePreviewPayload) {
    bridgeMocks.previewFile.mockResolvedValueOnce(nativePayload);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => { root.render(<FilePreviewApp />); });
    const calls = bridgeMocks.registerFilePreviewInitHandler.mock.calls as Array<[(config: FilePreviewInitMessage) => void]>;
    const handler = calls[calls.length - 1]?.[0];
    await act(async () => {
      handler?.({ path: RS_PATH, agentTaskId: 'task-1', rootTaskId: 'root-1' });
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });
    return {
      container,
      cleanup: () => {
        act(() => root.unmount());
        container.remove();
      },
    };
  }

  beforeEach(() => {
    apiMocks.listArtifactRevisions.mockResolvedValue({
      revisions: [
        { revision: 2, display_name: 'commands.rs', content_kind: 'code', byte_count: 12, created_at: '2026-10-16T12:00:00Z' },
        { revision: 1, display_name: 'commands.rs', content_kind: 'code', byte_count: 10, created_at: '2026-10-16T11:00:00Z' },
      ],
    });
    apiMocks.getArtifactRevision.mockImplementation((_task: string, _artifact: string, revision: number) =>
      Promise.resolve({ revision, content: revision === 2 ? 'fn main() { run(); }\n' : 'fn main() {}\n' }));
  });

  it('reviews a file the native layer does not recognize through the task, with the same snapshot and diff as the panel', async () => {
    apiMocks.getAgentTaskDetail.mockResolvedValue(taskDetail());
    const view = await openFromTask(rustPayload('unsupported'));
    try {
      expect(apiMocks.getAgentTaskDetail).toHaveBeenCalledWith('task-1');
      expect(view.container.querySelector('.artifact-review-workspace')).not.toBeNull();
      expect(view.container.textContent).toContain('Code Preview');
      // A previous layer can still be fading out; only the current one counts.
      const currentLayer = view.container.querySelector('.file-preview-window-body-layer[data-presence-phase="present"]');
      expect(currentLayer?.textContent).not.toContain('not supported by the in-app preview');
      expect(apiMocks.listArtifactRevisions).toHaveBeenCalledWith('task-1', 'artifact-rs');
      expect(view.container.textContent).toContain('Task snapshot');
      expect(view.container.textContent).toContain('fn main() { run(); }');
      const diffButton = Array.from(view.container.querySelectorAll<HTMLButtonElement>('.artifact-review-mode'))
        .find(button => button.textContent === 'Diff');
      expect(diffButton?.disabled).toBe(false);
      expect(managedHistoryMocks.listManagedFileVersions).not.toHaveBeenCalled();
    } finally {
      view.cleanup();
    }
  });

  it('falls back to the native preview when the task does not know the file', async () => {
    apiMocks.getAgentTaskDetail.mockResolvedValue(taskDetail([]));
    const view = await openFromTask(rustPayload('code'));
    try {
      expect(view.container.querySelector('.artifact-review-workspace')).toBeNull();
      expect(view.container.querySelector('.file-preview-window-source')?.textContent).toContain('fn main() {}');
    } finally {
      view.cleanup();
    }
  });

  it('falls back to the native preview when the task lookup fails', async () => {
    apiMocks.getAgentTaskDetail.mockRejectedValue(new Error('offline'));
    const view = await openFromTask(rustPayload('code'));
    try {
      expect(view.container.querySelector('.artifact-review-workspace')).toBeNull();
      expect(view.container.querySelector('.file-preview-window-source')).not.toBeNull();
    } finally {
      view.cleanup();
    }
  });

  it('does not look up a task when the window was opened without one', async () => {
    const view = await renderPreview(payload('markdown', '# Overview'));
    try {
      expect(apiMocks.getAgentTaskDetail).not.toHaveBeenCalled();
    } finally {
      view.cleanup();
    }
  });
});

describe('FilePreviewApp window actions', () => {
  it('offers Open File and Show in Folder as labeled icon buttons that call the bridge', async () => {
    const view = await renderPreview(payload('text', 'hello'));
    try {
      const open = view.container.querySelector<HTMLButtonElement>('.file-preview-window-actions [aria-label="Open File"]');
      const reveal = view.container.querySelector<HTMLButtonElement>('.file-preview-window-actions [aria-label="Show in Folder"]');
      expect(open).not.toBeNull();
      expect(reveal).not.toBeNull();
      expect(open?.getAttribute('title')).toBe('Open File');
      expect(reveal?.getAttribute('title')).toBe('Show in Folder');
      expect(open?.textContent).toBe('');
      expect(reveal?.textContent).toBe('');
      // The same icons as the run panel's document preview: the document glyph for Open File and the folder symbol for Show in Folder.
      expect(open?.querySelector('svg')).not.toBeNull();
      expect(reveal?.querySelector('span')).not.toBeNull();
      // They are the run panel's own button, only larger, so the colors and icon proportion cannot drift apart.
      expect(open?.classList.contains('tray-artifact-preview-close')).toBe(true);
      expect(open?.classList.contains('tray-artifact-preview-close--large')).toBe(true);
      expect(reveal?.classList.contains('tray-artifact-preview-close--large')).toBe(true);
      act(() => { open?.click(); });
      act(() => { reveal?.click(); });
      expect(bridgeMocks.openFile).toHaveBeenCalledWith('/private/reports/résumé-東京.md');
      expect(bridgeMocks.openContainingFolder).toHaveBeenCalledWith('/private/reports/résumé-東京.md');
    } finally {
      view.cleanup();
    }
  });
});

describe('FilePreviewApp window pin', () => {
  const pinButton = (container: HTMLElement) => container.querySelector<HTMLButtonElement>('.file-preview-window-controls [aria-label$="this desktop"]');

  it('starts unpinned, pins and unpins the window from its controls, and hides the pin while collapsed', async () => {
    const view = await renderPreview(payload('text', 'hello'));
    try {
      expect(pinButton(view.container)?.getAttribute('aria-label')).toBe('Pin to this desktop');
      expect(pinButton(view.container)?.getAttribute('aria-pressed')).toBe('false');
      expect(bridgeMocks.setWindowPinned).not.toHaveBeenCalled();

      act(() => { pinButton(view.container)?.click(); });
      expect(bridgeMocks.setWindowPinned).toHaveBeenLastCalledWith(true);
      expect(pinButton(view.container)?.getAttribute('aria-label')).toBe('Unpin from this desktop');

      const collapse = view.container.querySelector<HTMLButtonElement>('[aria-label="Collapse preview window"]');
      act(() => { collapse?.click(); });
      expect(pinButton(view.container)).toBeNull();

      act(() => { view.container.querySelector<HTMLButtonElement>('[aria-label="Expand preview window"]')?.click(); });
      expect(pinButton(view.container)?.getAttribute('aria-label')).toBe('Unpin from this desktop');

      act(() => { pinButton(view.container)?.click(); });
      expect(bridgeMocks.setWindowPinned.mock.calls).toEqual([[true], [false]]);
    } finally {
      view.cleanup();
    }
  });
});

describe('FilePreviewApp collapse', () => {
  const collapseButton = (container: HTMLElement) => container.querySelector<HTMLButtonElement>('.file-preview-window-controls [aria-label$="preview window"][aria-label^="Collapse"], .file-preview-window-controls [aria-label^="Expand"]');

  it('offers a collapse control beside Close and Minimize that tucks the window down to its header and expands it again', async () => {
    const view = await renderPreview(payload('text', 'hello'));
    try {
      const button = collapseButton(view.container);
      expect(button?.getAttribute('aria-label')).toBe('Collapse preview window');
      expect(button?.getAttribute('title')).toBe('Collapse preview window (⌘E)');
      expect(view.container.querySelector('.file-preview-window')?.classList.contains('is-collapsed')).toBe(false);

      act(() => { button?.click(); });

      expect(bridgeMocks.toggleFilePreviewCollapse).toHaveBeenCalledTimes(1);
      const compactSize = bridgeMocks.toggleFilePreviewCollapse.mock.calls[0][0] as { width: number; height: number };
      expect(compactSize.width).toBeGreaterThan(0);
      expect(compactSize.height).toBeGreaterThan(0);
      expect(view.container.querySelector('.file-preview-window')?.classList.contains('is-collapsed')).toBe(true);
      expect(collapseButton(view.container)?.getAttribute('aria-label')).toBe('Expand preview window');

      act(() => { collapseButton(view.container)?.click(); });

      expect(bridgeMocks.toggleFilePreviewCollapse).toHaveBeenCalledTimes(2);
      expect(bridgeMocks.toggleFilePreviewCollapse.mock.calls[1][0]).toBeUndefined();
      expect(view.container.querySelector('.file-preview-window')?.classList.contains('is-collapsed')).toBe(false);
    } finally {
      view.cleanup();
    }
  });

  it('collapses and expands on Command-E', async () => {
    const view = await renderPreview(payload('text', 'hello'));
    try {
      act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', metaKey: true, bubbles: true, cancelable: true })); });
      expect(view.container.querySelector('.file-preview-window')?.classList.contains('is-collapsed')).toBe(true);

      act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', metaKey: true, bubbles: true, cancelable: true })); });
      expect(view.container.querySelector('.file-preview-window')?.classList.contains('is-collapsed')).toBe(false);
    } finally {
      view.cleanup();
    }
  });

  it('keeps the loaded file in the page while collapsed, so expanding shows it as it was', async () => {
    const view = await renderPreview(payload('text', 'kept while collapsed'));
    try {
      act(() => { collapseButton(view.container)?.click(); });

      expect(view.container.querySelector('.file-preview-window-source')?.textContent).toBe('kept while collapsed');
      expect(bridgeMocks.previewFile).toHaveBeenCalledTimes(1);
    } finally {
      view.cleanup();
    }
  });

  it('reports the header drag geometry to native so the whole gap between the buttons drags the window', async () => {
    const view = await renderPreview(payload('text', 'hello'));
    try {
      expect(bridgeMocks.reportWidgetHeaderDragGeometry).toHaveBeenCalled();
      const [, ranges] = bridgeMocks.reportWidgetHeaderDragGeometry.mock.calls[0] as [number, Array<{ start: number; end: number }>];
      expect(Array.isArray(ranges)).toBe(true);
    } finally {
      view.cleanup();
    }
  });

  it('does not open find while collapsed, because the text is hidden', async () => {
    const view = await renderPreview(payload('text', 'hello'));
    try {
      act(() => { collapseButton(view.container)?.click(); });
      const content = view.container.querySelector<HTMLElement>('.file-preview-window-content');
      act(() => { content?.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })); });

      expect(view.container.querySelector('.basil-find-overlay')).toBeNull();
    } finally {
      view.cleanup();
    }
  });
});

describe('FilePreviewApp find', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  function pressCommandF() {
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })); });
  }

  function typeQuery(container: HTMLElement, value: string) {
    const input = container.querySelector<HTMLInputElement>('.basil-find-bar input')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setValue.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  it('opens on Command-F inside the content area, counts and steps matches in a source file, and closes on Escape', async () => {
    const view = await renderPreview(payload('text', 'alpha beta alpha gamma alpha'));
    try {
      expect(view.container.querySelector('.basil-find-bar')).toBeNull();
      pressCommandF();
      const bar = view.container.querySelector('.file-preview-window-content .basil-find-bar');
      expect(bar).not.toBeNull();
      expect(view.container.querySelector('.file-preview-window-header .basil-find-bar')).toBeNull();
      expect(document.activeElement).toBe(bar?.querySelector('input'));

      typeQuery(view.container, 'alpha');
      expect(view.container.querySelector('.basil-find-bar__count')?.textContent).toBe('1 of 3');

      const input = view.container.querySelector<HTMLInputElement>('.basil-find-bar input')!;
      act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
      expect(view.container.querySelector('.basil-find-bar__count')?.textContent).toBe('2 of 3');
      act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })); });
      expect(view.container.querySelector('.basil-find-bar__count')?.textContent).toBe('1 of 3');

      typeQuery(view.container, 'zzz');
      expect(view.container.querySelector('.basil-find-bar__count')?.textContent).toBe('No results');

      act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
      expect(view.container.querySelector('.basil-find-bar')).toBeNull();
    } finally {
      view.cleanup();
    }
  });

  it('searches the rendered text of a Markdown file, not its markup', async () => {
    const view = await renderPreview(payload('markdown', '# Quarterly plan\n\nThe **plan** covers the plan for next quarter.'));
    try {
      pressCommandF();
      typeQuery(view.container, 'plan');
      expect(view.container.querySelector('.basil-find-bar__count')?.textContent).toBe('1 of 3');
    } finally {
      view.cleanup();
    }
  });

  it('searches the cells of a CSV table', async () => {
    const csv = { ...payload('csv', 'name,city\nAda,Paris\nGrace,Paris\n'), path: '/tmp/people.csv', name: 'people.csv' };
    const view = await renderPreview(csv);
    try {
      pressCommandF();
      typeQuery(view.container, 'paris');
      expect(view.container.querySelector('.basil-find-bar__count')?.textContent).toBe('1 of 2');
    } finally {
      view.cleanup();
    }
  });

  it('does nothing on Command-F for a PDF or an image, which have no text to search', async () => {
    for (const kind of ['pdf', 'image'] as const) {
      const view = await renderPreview(payload(kind));
      try {
        pressCommandF();
        expect(view.container.querySelector('.basil-find-bar')).toBeNull();
      } finally {
        view.cleanup();
      }
    }
  });

  it('closes the bar when the window is pointed at another file', async () => {
    const view = await renderPreview(payload('text', 'alpha beta alpha'));
    try {
      pressCommandF();
      expect(view.container.querySelector('.basil-find-bar')).not.toBeNull();
      const initCalls = bridgeMocks.registerFilePreviewInitHandler.mock.calls as Array<[(config: FilePreviewInitMessage) => void]>;
      const initHandler = initCalls[initCalls.length - 1][0];
      bridgeMocks.previewFile.mockResolvedValueOnce({ ...payload('text', 'other file'), path: '/tmp/other.txt', name: 'other.txt' });
      await act(async () => {
        initHandler({ path: '/tmp/other.txt' });
        await Promise.resolve();
      });
      expect(view.container.querySelector('.basil-find-bar')).toBeNull();
    } finally {
      view.cleanup();
    }
  });
});
