import './backend-liveness-banner.css';
import { useBackendLiveness, type BackendLivenessSource } from './useBackendLiveness';
import type { BackendLivenessState } from '../websocket/reconnectingWebSocket';

export const BACKEND_STALE_MESSAGE =
  "Basil's background service isn't responding. Waiting for it to recover.";
export const BACKEND_DISCONNECTED_MESSAGE = "Basil's background service is offline. Reconnecting...";

export function BackendLivenessNotice({ liveness }: { liveness: BackendLivenessState }) {
  if (liveness !== 'stale' && liveness !== 'disconnected') return null;

  const message = liveness === 'stale' ? BACKEND_STALE_MESSAGE : BACKEND_DISCONNECTED_MESSAGE;
  return (
    <div
      role="alert"
      className={`backend-liveness-banner backend-liveness-banner--${liveness}`}
      data-liveness={liveness}
      title={message}
    >
      <span className="backend-liveness-banner__marker" aria-hidden="true" />
      <span className="backend-liveness-banner__text">{message}</span>
    </div>
  );
}

/** Shows a notice when the backend stops answering or the connection drops. In a very short or narrow window, such as a collapsed task window, it becomes a thin line along the bottom edge instead of covering the content. */
export function BackendLivenessBanner({ socket }: { socket: BackendLivenessSource }) {
  const liveness = useBackendLiveness(socket);
  return <BackendLivenessNotice liveness={liveness} />;
}
