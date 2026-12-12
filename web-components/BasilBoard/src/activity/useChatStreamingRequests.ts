import { useEffect, useState } from 'react';
import type { WSEvent } from '../contracts';
import { basilBoardWebSocket } from '../services/websocket';
import type { ChatStreamingRequest } from './types';

/** A reply that has sent nothing for this long is treated as finished, so a lost final event cannot leave the bubble working forever. */
export const CHAT_STREAMING_STALE_MS = 90_000;
const CHAT_STREAMING_SWEEP_MS = 15_000;

export interface TrackedChatRequest extends ChatStreamingRequest {
  lastSeenAt: number;
}

export type TrackedChatRequests = ReadonlyMap<string, TrackedChatRequest>;

/** Applies one socket event to the replies known to be streaming. Returns the same map when the event changes nothing. */
export function reduceChatStreaming(requests: TrackedChatRequests, event: WSEvent, now: number): TrackedChatRequests {
  const requestId = typeof event.request_id === 'string' && event.request_id ? event.request_id : null;
  const conversationId = typeof event.conversation_id === 'string' && event.conversation_id ? event.conversation_id : null;

  if (event.event_type === 'conversation_token' && requestId) {
    if (event.is_final) return withoutRequest(requests, requestId);
    const next = new Map(requests);
    next.set(requestId, { requestId, conversationId: conversationId ?? requests.get(requestId)?.conversationId ?? null, lastSeenAt: now });
    return next;
  }
  if ((event.event_type === 'conversation_message' || event.event_type === 'conversation_error') && requestId) {
    return withoutRequest(requests, requestId);
  }
  if (event.event_type === 'conversation_canceled') {
    if (requestId) return withoutRequest(requests, requestId);
    if (conversationId) {
      const remaining = [...requests.values()].filter((request) => request.conversationId !== conversationId);
      return remaining.length === requests.size ? requests : new Map(remaining.map((request) => [request.requestId, request]));
    }
  }
  return requests;
}

/** Drops replies that have been quiet for too long. Returns the same map when none have. */
export function sweepStaleChatRequests(requests: TrackedChatRequests, now: number): TrackedChatRequests {
  const fresh = [...requests.values()].filter((request) => now - request.lastSeenAt < CHAT_STREAMING_STALE_MS);
  return fresh.length === requests.size ? requests : new Map(fresh.map((request) => [request.requestId, request]));
}

function withoutRequest(requests: TrackedChatRequests, requestId: string): TrackedChatRequests {
  if (!requests.has(requestId)) return requests;
  const next = new Map(requests);
  next.delete(requestId);
  return next;
}

function requestsKey(requests: TrackedChatRequests): string {
  return [...requests.values()].map((request) => `${request.requestId}:${request.conversationId ?? ''}`).sort().join('|');
}

/** The replies streaming in right now, seen on the Board's socket whether or not the Chats tab is mounted. A reply sends a token at a time, so the timestamps live in a ref and the component only updates when the set of replies changes. */
export function useChatStreamingRequests(enabled = true): ChatStreamingRequest[] {
  const [requests, setRequests] = useState<ChatStreamingRequest[]>([]);

  useEffect(() => {
    if (!enabled) {
      setRequests([]);
      return undefined;
    }
    let tracked: TrackedChatRequests = new Map();
    let key = '';
    const publish = (next: TrackedChatRequests) => {
      tracked = next;
      const nextKey = requestsKey(next);
      if (nextKey === key) return;
      key = nextKey;
      setRequests([...next.values()].map(({ requestId, conversationId }) => ({ requestId, conversationId })));
    };
    const unsubscribe = basilBoardWebSocket.subscribe((event) => {
      publish(reduceChatStreaming(tracked, event, Date.now()));
    });
    const sweep = window.setInterval(() => {
      if (tracked.size > 0) publish(sweepStaleChatRequests(tracked, Date.now()));
    }, CHAT_STREAMING_SWEEP_MS);
    return () => {
      unsubscribe();
      window.clearInterval(sweep);
    };
  }, [enabled]);

  return requests;
}
