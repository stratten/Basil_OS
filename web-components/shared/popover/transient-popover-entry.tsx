import { createRoot } from 'react-dom/client';
import { TransientPopoverApp, type TransientPopoverPayload } from './TransientPopoverApp';

declare global {
  interface Window {
    webkit?: {
      messageHandlers?: Record<string, { postMessage: (payload: unknown) => void }>;
    };
  }
}

function postPopoverResult(result: Record<string, unknown>): void {
  window.webkit?.messageHandlers?.transientPopoverBridge?.postMessage(result);
}

function readInitialPayload(): TransientPopoverPayload {
  try {
    const raw = new URLSearchParams(window.location.search).get('payload');
    if (raw) {
      return JSON.parse(raw) as TransientPopoverPayload;
    }
  } catch {
    // Fall through to safe empty error payload
  }
  return { kind: 'transcriptionError', errorMessage: 'Unable to load popover payload.' };
}

const rootEl = document.getElementById('root');
if (rootEl) {
  const payload = readInitialPayload();
  createRoot(rootEl).render(
    <TransientPopoverApp
      payload={payload}
      onSelectModel={(modelId) => postPopoverResult({ action: 'selectModel', modelId })}
      onRetry={() => postPopoverResult({ action: 'retry' })}
      onDismiss={() => postPopoverResult({ action: 'dismiss' })}
    />,
  );
}
