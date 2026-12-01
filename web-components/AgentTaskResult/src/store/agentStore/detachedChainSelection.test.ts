import { beforeEach, describe, expect, it } from 'vitest';
import type { WSEvent } from '../../types';
import { resetComposerDrafts } from '../composerDraftStore';
import { AgentStore } from './websocketHandlers';

const progressEvent = (taskId: string, rootId?: string): WSEvent => ({
  event_type: 'agent_progress_update',
  agent_task_id: taskId,
  root_task_id: rootId,
  timeline_entry: { id: `step-${taskId}`, type: 'step', timestamp: '2026-11-29T20:00:00Z', content: 'Working', metadata: { progress_status: 'in_progress' } },
} as WSEvent);

describe('a chain that is open in a detached window', () => {
  beforeEach(() => resetComposerDrafts());

  it('does not take over this window when a new turn of the chain first arrives as a live event', () => {
    const store = new AgentStore();
    store.registerAgent('viewed');
    store.registerAgent('chain-root');
    store.setDetachedRootsElsewhere(['chain-root']);

    store.handleWSEvent(progressEvent('turn-2', 'chain-root'));

    expect(store.getSelectedAgentId()).toBe('viewed');
    expect(store.getAgent('chain-root')?.currentTurnTaskId).toBe('turn-2');
    expect(store.getAgent('chain-root')?.status).toBe('processing');
    expect(store.isFollowUp('turn-2')).toBe(true);
  });

  it('still moves to the chain for a turn on a chain that no other window shows', () => {
    const store = new AgentStore();
    store.registerAgent('viewed');
    store.registerAgent('chain-root');
    store.setDetachedRootsElsewhere(['some-other-chain']);

    store.handleWSEvent(progressEvent('turn-2', 'chain-root'));

    expect(store.getSelectedAgentId()).toBe('chain-root');
  });

  it('registers an unknown detached chain without selecting it while nothing is open', () => {
    const store = new AgentStore();
    store.setDetachedRootsElsewhere(['chain-root']);

    store.handleWSEvent(progressEvent('turn-2', 'chain-root'));

    expect(store.getAgent('chain-root')).toBeDefined();
    expect(store.getSelectedAgentId()).toBeNull();
  });

  it('does not select a detached task that this window first meets without a root id', () => {
    const store = new AgentStore();
    store.setDetachedRootsElsewhere(['fresh-task']);

    store.handleWSEvent(progressEvent('fresh-task'));

    expect(store.getAgent('fresh-task')).toBeDefined();
    expect(store.getSelectedAgentId()).toBeNull();
  });

  it('does not take over this window when the chain is hydrated from the backend mid-run', () => {
    const store = new AgentStore();
    store.registerAgent('viewed');
    store.registerAgent('chain-root');
    store.setDetachedRootsElsewhere(['chain-root']);

    store.beginFollowUpTurn('turn-2', 'chain-root', undefined, 'chain-root');

    expect(store.getSelectedAgentId()).toBe('viewed');
    expect(store.getAgent('chain-root')?.currentTurnTaskId).toBe('turn-2');
  });

  it('still selects the chain for a follow-up the reader sent', () => {
    const store = new AgentStore();
    store.registerAgent('chain-root');
    store.registerAgent('other');
    store.selectAgent('other');
    store.setDetachedRootsElsewhere(['chain-root']);

    store.registerFollowUp('voice-follow-up', 'chain-root');

    expect(store.getSelectedAgentId()).toBe('chain-root');
  });

  it('selects the chain again once its window has closed', () => {
    const store = new AgentStore();
    store.registerAgent('viewed');
    store.registerAgent('chain-root');
    store.setDetachedRootsElsewhere(['chain-root']);
    store.handleWSEvent(progressEvent('turn-2', 'chain-root'));
    expect(store.getSelectedAgentId()).toBe('viewed');

    store.setDetachedRootsElsewhere([]);
    store.handleWSEvent(progressEvent('turn-3', 'chain-root'));

    expect(store.getSelectedAgentId()).toBe('chain-root');
  });

  it('replaces the set rather than adding to it', () => {
    const store = new AgentStore();
    store.registerAgent('viewed');
    store.registerAgent('chain-root');
    store.setDetachedRootsElsewhere(['chain-root']);
    store.setDetachedRootsElsewhere(['another-chain']);

    store.handleWSEvent(progressEvent('turn-2', 'chain-root'));

    expect(store.getSelectedAgentId()).toBe('chain-root');
  });
});
