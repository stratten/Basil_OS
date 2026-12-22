// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const getDocumentMock = vi.fn();
const { MockGlobalWorkerOptions } = vi.hoisted(() => ({
  MockGlobalWorkerOptions: class {
    static workerSrc = '';
  },
}));

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: MockGlobalWorkerOptions,
  getDocument: (...args: unknown[]) => getDocumentMock(...args),
}));

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '/assets/pdf.worker.min.mjs' }));

import { PdfArtifactViewer } from './PdfArtifactViewer';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe('PdfArtifactViewer', () => {
  afterEach(() => {
    getDocumentMock.mockReset();
  });

  it('points pdf.js at the bundled worker, whose options object is a class', () => {
    expect(MockGlobalWorkerOptions.workerSrc).toBe('/assets/pdf.worker.min.mjs');
  });

  it('renders multi-page indicator and handles empty/corrupt/password-protected PDFs cleanly', async () => {
    const destroyDoc = vi.fn().mockResolvedValue(undefined);
    const renderPromise = Promise.resolve();
    getDocumentMock.mockReturnValueOnce({
      destroy: vi.fn(),
      promise: Promise.resolve({
        numPages: 3,
        destroy: destroyDoc,
        getPage: vi.fn().mockResolvedValue({
          getViewport: () => ({ width: 612, height: 792 }),
          render: () => ({ promise: renderPromise, cancel: vi.fn() }),
        }),
      }),
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <PdfArtifactViewer
          source="data:application/pdf;base64,JVBERi0xLjQ="
          displayName="report.pdf"
          localPath="C:\\Users\\demo\\report.pdf"
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="pdf-page-indicator"]')?.textContent).toBe('Page 1 of 3');

    const onOpenFile = vi.fn();
    getDocumentMock.mockReturnValueOnce({
      destroy: vi.fn(),
      promise: Promise.reject(Object.assign(new Error('Need password'), { name: 'PasswordException' })),
    });

    await act(async () => {
      root.render(
        <PdfArtifactViewer
          source="data:application/pdf;base64,JVBERi0xLjU="
          displayName="locked.pdf"
          localPath={'C:\\Users\\demo\\locked.pdf'}
          onOpenFile={onOpenFile}
        />,
      );
      await Promise.resolve();
    });

    expect(container.textContent).toContain('password-protected');
    const openBtn = container.querySelector<HTMLButtonElement>('[role="alert"] button');
    expect(openBtn).not.toBeNull();
    act(() => {
      openBtn!.click();
    });
    expect(onOpenFile).toHaveBeenCalledWith('C:\\Users\\demo\\locked.pdf');

    await act(async () => {
      root.render(<PdfArtifactViewer source={new Uint8Array(0)} displayName="empty.pdf" />);
      await Promise.resolve();
    });
    expect(container.textContent).toContain('PDF file is empty.');

    act(() => {
      root.unmount();
    });
    container.remove();
  });
});
