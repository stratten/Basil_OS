import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  enqueueBoardActivityChanged,
  notifyConversationVoiceState,
  notifyDetachedConversations,
  parseBoardActivityPayload,
  resetBoardActivityBridgeForTesting,
  subscribeBoardActivity,
  subscribeConversationVoiceState,
  subscribeDetachedConversations,
} from './boardActivityBridge';

const VALID = {
  standaloneVisible: { agentTasks: true, meetings: false, chats: false },
  detachedAgentRootIds: ['root-a'],
  meeting: 'recording',
};

describe('boardActivityBridge', () => {
  beforeEach(() => resetBoardActivityBridgeForTesting());
  afterEach(() => resetBoardActivityBridgeForTesting());

  it('reads a well formed native report', () => {
    expect(parseBoardActivityPayload(VALID)).toEqual(VALID);
  });

  it('rejects a report that is missing a part, has an unknown meeting state, or is not an object', () => {
    expect(parseBoardActivityPayload(null)).toBeNull();
    expect(parseBoardActivityPayload('x')).toBeNull();
    expect(parseBoardActivityPayload({ ...VALID, meeting: 'dancing' })).toBeNull();
    expect(parseBoardActivityPayload({ ...VALID, detachedAgentRootIds: 'root-a' })).toBeNull();
    expect(parseBoardActivityPayload({ ...VALID, standaloneVisible: undefined })).toBeNull();
  });

  it('treats a flag that is not exactly true as false and drops ids that are not text', () => {
    const parsed = parseBoardActivityPayload({
      ...VALID,
      standaloneVisible: { agentTasks: 'yes', meetings: 1 },
      detachedAgentRootIds: ['a', 3, '', null],
    });

    expect(parsed?.standaloneVisible).toEqual({ agentTasks: false, meetings: false, chats: false });
    expect(parsed?.detachedAgentRootIds).toEqual(['a']);
  });

  it('delivers the latest report to a listener that subscribes late, and every change after', () => {
    enqueueBoardActivityChanged(VALID);
    const listener = vi.fn();

    const unsubscribe = subscribeBoardActivity(listener);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenLastCalledWith(VALID);

    enqueueBoardActivityChanged({ ...VALID, meeting: 'idle' });
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    enqueueBoardActivityChanged({ ...VALID, meeting: 'paused' });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('ignores a malformed report and keeps the last good one', () => {
    enqueueBoardActivityChanged(VALID);
    enqueueBoardActivityChanged({ nonsense: true });
    const listener = vi.fn();

    subscribeBoardActivity(listener);

    expect(listener).toHaveBeenCalledWith(VALID);
  });

  it('is installed as the native callback on the bridge', () => {
    window.basilBoardBridge?.onBoardActivityChanged?.(VALID as never);
    const listener = vi.fn();

    subscribeBoardActivity(listener);

    expect(listener).toHaveBeenCalledWith(VALID);
  });

  it('fans conversation voice states out to every listener', () => {
    const first = vi.fn();
    const second = vi.fn();
    subscribeConversationVoiceState(first);
    const unsubscribeSecond = subscribeConversationVoiceState(second);

    notifyConversationVoiceState({ state: 'recording' });
    unsubscribeSecond();
    notifyConversationVoiceState({ state: 'idle' });

    expect(first.mock.calls.map(([payload]) => payload.state)).toEqual(['recording', 'idle']);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('remembers the conversations open in their own window for a listener that subscribes late', () => {
    notifyDetachedConversations({ conversationIds: ['c1', 'c2'] });
    const listener = vi.fn();

    subscribeDetachedConversations(listener);
    expect(listener).toHaveBeenLastCalledWith(['c1', 'c2']);

    notifyDetachedConversations({ conversationIds: [] });
    expect(listener).toHaveBeenLastCalledWith([]);
  });
});
