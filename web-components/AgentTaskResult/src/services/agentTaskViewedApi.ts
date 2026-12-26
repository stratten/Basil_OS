import { request } from './api';

/** Tells the backend the reader has looked at a task chain, which clears the blue unread dot on the Pensieve map and list for good. Bookkeeping only: a failure leaves the dot until the next view and is never shown to the reader. */
export async function markAgentTaskViewed(agentTaskId: string): Promise<void> {
  try {
    await request('PUT', `/api/v1/agent-tasks/viewed/${encodeURIComponent(agentTaskId)}`);
  } catch {
    // The task may not be stored yet, or the backend may be restarting.
  }
}
