import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WSEvent } from '../contracts';
import {
  CHAT_STREAMING_STALE_MS,
  reduceChatStreaming,
  sweepStaleChatRequests,
  useChatStreamingRequests,
  type TrackedChatRequests,
} from './useChatStreamingRequests';

const websocketMocks = vi.hoisted(() => {
  const handlers: Array<(event: unknown) => void> = [];
  return {
    handlers,
    emit(event: unknown) {
      for (const handler of [...handlers]) handler(event);
    },
    subscribe: vi.fn((handler: (event: unknown) => void) => {
      handlers.push(handler);
      return () => {
        const index = handlers.indexOf(handler);
        if (index !== -1) handlers.splice(index, 1);
      };
    }),
  };
});

vi.mock('../services/websocket', () => ({ basilBoardWebSocket: { subscribe: websocketMocks.subscribe } }));

const empty: TrackedChatRequests = new Map();
const token = (extra: Partial<WSEvent> = {}): WSEvent => ({ event_type: 'conversation_token', request_id: 'r1', conversation_id: 'c1', ...extra });

describe('reduceChatStreaming', () => {
  it('starts tracking a reply on its first token and keeps the conversation it names', () => {
    const next = reduceChatStreaming(empty, token(), 100);

    expect([...next.values()]).toEqual([{ requestId: 'r1', conversationId: 'c1', lastSeenAt: 100 }]);
  });

  it('refreshes the timestamp on each token and keeps a conversation the token does not name', () => {
    const first = reduceChatStreaming(empty, token(), 100);
    const next = reduceChatStreaming(first, token({ conversation_id: undefined }), 200);

    expect(next.get('r1')).toEqual({ requestId: 'r1', conversationId: 'c1', lastSeenAt: 200 });
  });

  it('stops tracking a reply on its final token, its message, or an error', () => {
    const tracked = reduceChatStreaming(empty, token(), 100);

    expect(reduceChatStreaming(tracked, token({ is_final: true }), 110).size).toBe(0);
    expect(reduceChatStreaming(tracked, { event_type: 'conversation_message', request_id: 'r1', message: 'hi' }, 110).size).toBe(0);
    expect(reduceChatStreaming(tracked, { event_type: 'conversation_error', request_id: 'r1' }, 110).size).toBe(0);
  });

  it('stops tracking a canceled reply by request, or every reply in a canceled conversation', () => {
    let tracked = reduceChatStreaming(empty, token(), 100);
    tracked = reduceChatStreaming(tracked, token({ request_id: 'r2', conversation_id: 'c2' }), 100);

    expect([...reduceChatStreaming(tracked, { event_type: 'conversation_canceled', request_id: 'r1' }, 110).keys()]).toEqual(['r2']);
    expect([...reduceChatStreaming(tracked, { event_type: 'conversation_canceled', conversation_id: 'c2' }, 110).keys()]).toEqual(['r1']);
  });

  it('returns the same map for events that change nothing', () => {
    const tracked = reduceChatStreaming(empty, token(), 100);

    expect(reduceChatStreaming(tracked, { event_type: 'conversation_message', request_id: 'unknown', message: 'x' }, 110)).toBe(tracked);
    expect(reduceChatStreaming(tracked, { event_type: 'agent_task_progress', agent_task_id: 'a' }, 110)).toBe(tracked);
    expect(reduceChatStreaming(tracked, { event_type: 'conversation_canceled' }, 110)).toBe(tracked);
    expect(reduceChatStreaming(empty, { event_type: 'conversation_token' }, 110)).toBe(empty);
  });
});

describe('sweepStaleChatRequests', () => {
  it('drops a reply that has been quiet too long and keeps a fresh one', () => {
    let tracked = reduceChatStreaming(empty, token(), 0);
    tracked = reduceChatStreaming(tracked, token({ request_id: 'r2' }), CHAT_STREAMING_STALE_MS - 1);

    const swept = sweepStaleChatRequests(tracked, CHAT_STREAMING_STALE_MS);

    expect([...swept.keys()]).toEqual(['r2']);
    expect(sweepStaleChatRequests(swept, CHAT_STREAMING_STALE_MS)).toBe(swept);
  });
});

describe('useChatStreamingRequests', () => {
  beforeEach(() => {
    websocketMocks.handlers.splice(0);
    websocketMocks.subscribe.mockClear();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('reports a reply while it streams and clears it on its final token', () => {
    const { result } = renderHook(() => useChatStreamingRequests());
    expect(result.current).toEqual([]);

    act(() => websocketMocks.emit(token()));
    expect(result.current).toEqual([{ requestId: 'r1', conversationId: 'c1' }]);

    act(() => websocketMocks.emit(token({ is_final: true })));
    expect(result.current).toEqual([]);
  });

  it('does not produce a new list for every token of the same reply', () => {
    const { result } = renderHook(() => useChatStreamingRequests());
    act(() => websocketMocks.emit(token()));
    const first = result.current;

    act(() => websocketMocks.emit(token()));
    act(() => websocketMocks.emit(token()));

    expect(result.current).toBe(first);
  });

  it('clears a reply that goes quiet', () => {
    const { result } = renderHook(() => useChatStreamingRequests());
    act(() => websocketMocks.emit(token()));

    act(() => {
      vi.advanceTimersByTime(CHAT_STREAMING_STALE_MS + 16_000);
    });

    expect(result.current).toEqual([]);
  });

  it('does not listen while disabled and stops listening when it unmounts', () => {
    const { unmount } = renderHook(() => useChatStreamingRequests(false));
    expect(websocketMocks.subscribe).not.toHaveBeenCalled();
    unmount();

    const enabled = renderHook(() => useChatStreamingRequests());
    expect(websocketMocks.handlers).toHaveLength(1);
    enabled.unmount();
    expect(websocketMocks.handlers).toHaveLength(0);
  });
});
