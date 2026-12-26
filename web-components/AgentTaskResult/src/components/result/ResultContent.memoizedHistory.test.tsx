// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ResultContent from './ResultContent';
import { applyHostChainExpansion } from '../../app/display/chainExpansionPreference';
import { resetPendingFollowUpsForTests } from '../../store/pendingFollowUps';
import { AgentStore } from '../../store/agentStore/websocketHandlers';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const historyCardRenders = vi.hoisted(() => new Map<string, number>());

vi.mock('./HistoryCard', () => ({
  HistoryCard: ({ item, isExpanded, onToggle, onSelectDetail }: { item: { id: string }; isExpanded: boolean; onToggle: () => void; onSelectDetail?: (detail: unknown, isLatest: boolean) => void }) => {
    historyCardRenders.set(item.id, (historyCardRenders.get(item.id) ?? 0) + 1);
    return (
      <div className={isExpanded ? 'history-card history-card--expanded' : 'history-card'} data-run-content={item.id}>
        <button type="button" data-toggle={item.id} onClick={onToggle}>toggle</button>
        <button type="button" data-select={item.id} onClick={() => onSelectDetail?.({ id: 'detail-1' }, false)}>select</button>
      </div>
    );
  },
}));

vi.mock('../../services/bridge', () => ({
  openExternalUrl: vi.fn(),
  openFile: vi.fn(),
}));

vi.mock('../../services/api', () => ({
  saveAgentTaskAsSkill: vi.fn(),
  submitAgentTaskFeedback: vi.fn(),
  isApiReady: vi.fn().mockReturnValue(false),
  getPendingFollowUps: vi.fn().mockResolvedValue({ follow_ups: [] }),
  getReasoningModels: vi.fn().mockResolvedValue({ models: [], current_model: '', api_models_enabled: false }),
}));

describe('earlier turns of a long chain', () => {
  beforeEach(() => {
    resetPendingFollowUpsForTests();
    historyCardRenders.clear();
    applyHostChainExpansion('single');
  });

  afterEach(() => {
    applyHostChainExpansion(undefined);
  });

  it('render once, not again each time the current turn streams, and still answer to their latest handlers', () => {
    const store = new AgentStore();
    store.registerAgent('root-1', 'First question');
    store.setResult('root-1', 'First answer', []);
    store.updateStatus('root-1', 'completed');
    store.beginFollowUpTurn('turn-2', 'root-1');
    store.updateAgentTaskText('root-1', 'Second question');
    store.setResult('root-1', 'Second answer', []);
    store.updateStatus('root-1', 'completed');
    store.beginFollowUpTurn('turn-3', 'root-1');
    store.updateAgentTaskText('root-1', 'Third question');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const agent = store.getAgent('root-1')!;
    const selected: string[] = [];
    const render = (tag: string) => act(() => {
      root.render(
        <ResultContent
          agentTask={agent}
          onRetry={() => {}}
          onContinue={() => {}}
          onFocusRun={() => {}}
          onSelectDetail={(ownerTaskId) => selected.push(`${tag}:${ownerTaskId}`)}
        />,
      );
    });
    try {
      render('first');
      expect([...historyCardRenders.keys()]).toEqual(['root-1', 'turn-2']);
      const afterMount = new Map(historyCardRenders);

      store.setResult('root-1', 'Third answer, streaming', []);
      render('second');
      store.setResult('root-1', 'Third answer, streaming further', []);
      render('third');
      expect(historyCardRenders).toEqual(afterMount);

      act(() => { container.querySelector<HTMLElement>('[data-select="turn-2"]')!.click(); });
      expect(selected).toEqual(['third:turn-2']);

      // The newest earlier turns start open, so the toggle closes it, and the other earlier turn is not rendered again for that.
      expect(container.querySelector('[data-run-content="turn-2"]')!.className).toContain('history-card--expanded');
      act(() => { container.querySelector<HTMLElement>('[data-toggle="turn-2"]')!.click(); });
      expect(container.querySelector('[data-run-content="turn-2"]')!.className).not.toContain('history-card--expanded');
      expect(historyCardRenders.get('root-1')).toBe(afterMount.get('root-1'));
    } finally {
      act(() => { root.unmount(); });
      container.remove();
    }
  });
});
