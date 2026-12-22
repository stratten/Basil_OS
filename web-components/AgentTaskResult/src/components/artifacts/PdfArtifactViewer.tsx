import { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import './pdf-artifact-viewer.css';

// pdf.js exports `GlobalWorkerOptions` as a class, so this must not test for an object.
if (pdfjsLib.GlobalWorkerOptions && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

export type PdfZoomPreset = 0.75 | 1 | 1.25 | 'fit';

export interface PdfArtifactViewerProps {
  /** Base64 `data:application/pdf;base64,...` URL, local authenticated preview URL, or raw bytes. */
  source: string | Uint8Array;
  displayName: string;
  localPath?: string;
  onOpenFile?: (path: string) => void;
}

interface PdfPageSlotProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  zoom: PdfZoomPreset;
  containerWidth: number;
  onVisible: (pageNumber: number) => void;
}

function decodeBase64PdfDataUrl(dataUrl: string): Uint8Array {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) {
    throw new Error('Malformed PDF data URL.');
  }
  const base64 = dataUrl.slice(commaIdx + 1).trim();
  if (!base64) {
    throw new Error('PDF file is empty.');
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function PdfPageSlot({ pdfDoc, pageNumber, zoom, containerWidth, onVisible }: PdfPageSlotProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isNearViewport, setIsNearViewport] = useState(pageNumber <= 2);

  useEffect(() => {
    const node = shellRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setIsNearViewport(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setIsNearViewport(true);
            onVisible(pageNumber);
          }
        }
      },
      { rootMargin: '200px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [onVisible, pageNumber]);

  useEffect(() => {
    if (!isNearViewport) return undefined;
    let canceled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    (async () => {
      const page = await pdfDoc.getPage(pageNumber);
      if (canceled) return;
      const baseViewport = page.getViewport({ scale: 1 });
      const effectiveScale = zoom === 'fit'
        ? Math.max(0.5, Math.min(2.5, (Math.max(240, containerWidth - 24)) / Math.max(1, baseViewport.width)))
        : zoom;
      const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1;
      const viewport = page.getViewport({ scale: effectiveScale * dpr });
      const canvas = canvasRef.current;
      if (!canvas || canceled) return;
      const context = canvas.getContext('2d');
      if (!context) return;
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
      canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
      renderTask = page.render({ canvasContext: context, viewport });
      await renderTask.promise;
    })().catch(() => {
      // Ignore canceled render tasks during rapid zoom or artifact switches.
    });

    return () => {
      canceled = true;
      renderTask?.cancel();
    };
  }, [containerWidth, isNearViewport, pageNumber, pdfDoc, zoom]);

  return (
    <div ref={shellRef} className="pdf-artifact-viewer-page-shell" data-page-number={pageNumber}>
      <canvas
        ref={canvasRef}
        className="pdf-artifact-viewer-canvas"
        aria-label={`Page ${pageNumber} of ${pdfDoc.numPages}`}
      />
    </div>
  );
}

export function PdfArtifactViewer({ source, displayName, localPath, onOpenFile }: PdfArtifactViewerProps) {
  const pagesContainerRef = useRef<HTMLDivElement | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoom, setZoom] = useState<PdfZoomPreset>('fit');
  const [containerWidth, setContainerWidth] = useState(640);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMessage, setErrorMessage] = useState<string>('');

  useEffect(() => {
    const node = pagesContainerRef.current;
    if (!node) return undefined;
    const measure = () => {
      const width = node.getBoundingClientRect().width;
      if (width > 0) setContainerWidth(width);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let canceled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;

    setStatus('loading');
    setErrorMessage('');
    setPdfDoc(null);
    setNumPages(0);
    setCurrentPage(1);

    try {
      if (typeof source === 'string') {
        if (!source.trim()) {
          throw new Error('PDF file is empty.');
        }
        const documentInit = source.startsWith('data:')
          ? { data: decodeBase64PdfDataUrl(source) }
          : { url: source };
        loadingTask = pdfjsLib.getDocument(documentInit);
      } else {
        if (source.byteLength === 0) {
          throw new Error('PDF file is empty.');
        }
        loadingTask = pdfjsLib.getDocument({ data: source });
      }
    } catch (error) {
      setStatus('error');
      setErrorMessage(error instanceof Error ? error.message : 'Unable to read PDF document.');
      return undefined;
    }

    loadingTask.promise
      .then((doc) => {
        if (canceled) {
          void doc.destroy();
          return;
        }
        if (doc.numPages <= 0) {
          void doc.destroy();
          setStatus('error');
          setErrorMessage('PDF document has no renderable pages.');
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setStatus('ready');
      })
      .catch((error: unknown) => {
        if (canceled) return;
        const name = (error as { name?: string })?.name;
        const message = name === 'PasswordException'
          ? 'This PDF is password-protected and cannot be previewed inline.'
          : error instanceof Error && error.message
            ? error.message
            : 'Unable to render PDF preview.';
        setStatus('error');
        setErrorMessage(message);
      });

    return () => {
      canceled = true;
      void loadingTask?.destroy();
      void loadedDoc?.destroy();
    };
  }, [source]);

  return (
    <div className="pdf-artifact-viewer" aria-label={`PDF preview for ${displayName}`}>
      <div className="pdf-artifact-viewer-toolbar">
        <span data-testid="pdf-page-indicator">
          {status === 'ready' ? `Page ${currentPage} of ${numPages}` : displayName}
        </span>
        <div className="pdf-artifact-viewer-zoom" role="group" aria-label="PDF zoom">
          {([0.75, 1, 1.25, 'fit'] as const).map((preset) => (
            <button
              key={String(preset)}
              type="button"
              className={zoom === preset ? 'is-active' : undefined}
              aria-pressed={zoom === preset}
              onClick={() => setZoom(preset)}
            >
              {preset === 'fit' ? 'Fit width' : `${Math.round(preset * 100)}%`}
            </button>
          ))}
        </div>
      </div>

      <div ref={pagesContainerRef} className="pdf-artifact-viewer-pages">
        {status === 'loading' && (
          <p className="pdf-artifact-viewer-status" role="status">Loading PDF preview...</p>
        )}
        {status === 'error' && (
          <div className="pdf-artifact-viewer-status" role="alert">
            <p>{errorMessage || 'Unable to render PDF preview.'}</p>
            {localPath && onOpenFile && (
              <button type="button" onClick={() => onOpenFile(localPath)}>Open File</button>
            )}
          </div>
        )}
        {status === 'ready' && pdfDoc && Array.from({ length: numPages }, (_, index) => (
          <PdfPageSlot
            key={`${displayName}-${index + 1}`}
            pdfDoc={pdfDoc}
            pageNumber={index + 1}
            zoom={zoom}
            containerWidth={containerWidth}
            onVisible={setCurrentPage}
          />
        ))}
      </div>
    </div>
  );
}
