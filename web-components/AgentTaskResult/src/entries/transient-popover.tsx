import { createRoot } from 'react-dom/client';
import '../styles/theme.css';
import { applyHostFonts, applyHostTheme, type FontConfig, type ThemeConfig } from '@shared/theme/webTheme';
import {
  TransientPopoverApp,
  type TransientPopoverPayload,
} from '@shared/popover/TransientPopoverApp';

function readPayload(): TransientPopoverPayload {
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('payload');
    if (raw) {
      const parsed = JSON.parse(raw) as TransientPopoverPayload;
      if (parsed && (parsed.kind === 'modelPicker' || parsed.kind === 'transcriptionError')) {
        return parsed;
      }
    }
  } catch {
    // Fall back to empty error payload
  }
  return {
    kind: 'transcriptionError',
    errorMessage: 'No popover payload provided.',
  };
}

function postPopoverResult(result: Record<string, unknown>): void {
  const bridge = (
    window as unknown as {
      webkit?: { messageHandlers?: { transientPopoverBridge?: { postMessage: (v: unknown) => void } } };
    }
  ).webkit?.messageHandlers?.transientPopoverBridge;
  bridge?.postMessage(result);
}

const rootEl = document.getElementById('root');
if (rootEl) {
  const payload = readPayload();
  const appearance = payload as { theme?: ThemeConfig; fonts?: FontConfig };
  applyHostTheme(appearance.theme);
  applyHostFonts(appearance.fonts);
  createRoot(rootEl).render(
    <TransientPopoverApp
      payload={payload}
      onSelectModel={(modelId) => postPopoverResult({ action: 'selectModel', modelId })}
      onRetry={() => postPopoverResult({ action: 'retry' })}
      onDismiss={() => postPopoverResult({ action: 'dismiss', dismissed: true })}
    />,
  );
}
