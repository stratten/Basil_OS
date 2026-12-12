import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import type { WebSocketConnectionState } from '@shared/websocket/reconnectingWebSocket';
import { wsManager } from '../../services/websocket';
import { getRunningBackgroundJobs } from './quitJobsApi';
import { applyChainUpdate, applyRunningSnapshot, parseJobsUpdate, type QuitJob } from './quitJobsMerge';

/**
 * Keeps the Quit window's jobs current, the way the background jobs tray is kept current in a task window: the backend publishes `background_jobs_updated` while a job prints and when it starts or ends, and each one is applied to the list as it arrives. Whenever the connection opens, including after it dropped, the running jobs are read again, so nothing that happened while it was down is missed. Returns the state of the connection, so the window can say when updates are paused.
 *
 * Nothing is connected until `active` is true, which is once the first list has loaded, and the connection closes with the window.
 */
export function useLiveQuitJobs(wsUrl: string | null, active: boolean, setJobs: Dispatch<SetStateAction<QuitJob[]>>): WebSocketConnectionState {
  const [connection, setConnection] = useState<WebSocketConnectionState>('connecting');

  useEffect(() => {
    if (!active || !wsUrl) return undefined;
    let disposed = false;
    const stopEvents = wsManager.subscribe(event => {
      const update = parseJobsUpdate(event);
      if (update) setJobs(current => applyChainUpdate(current, update.rootTaskId, update.jobs));
    });
    const stopConnect = wsManager.onConnect(() => {
      getRunningBackgroundJobs()
        .then(response => {
          if (!disposed) setJobs(current => applyRunningSnapshot(current, response.jobs));
        })
        // The live events still arrive, so a failed read leaves the list as it is until the next one.
        .catch(() => undefined);
    });
    const stopState = wsManager.subscribeConnectionState(setConnection);
    wsManager.connect(wsUrl);
    return () => {
      disposed = true;
      stopEvents();
      stopConnect();
      stopState();
      wsManager.disconnect();
    };
  }, [active, wsUrl, setJobs]);

  return connection;
}
