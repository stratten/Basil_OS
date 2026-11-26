// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import type { ThinkingSegment } from '../../types';
import { ReasoningWithInteractions } from './InteractionExchange';
import type { UserInteraction } from './userInteractions';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const waiting: UserInteraction = {
  id: 'cp',
  entryId: 'user_interaction_cp',
  kind: 'clarification',
  status: 'waiting',
  prompt: 'Which hotel did you mean?',
  askedAt: '2026-10-04T23:40:02+00:00',
  responseHidden: false,
  options: [],
};

const answered: UserInteraction = {
  ...waiting,
  status: 'answered',
  response: 'La Fantaisie',
  respondedAt: '2026-10-04T23:44:00+00:00',
};

const beforeQuestion: ThinkingSegment = {
  iteration: 1,
  text: 'Looking up the hotel',
  isComplete: true,
  recordedAt: '2026-10-04T23:39:00+00:00',
};

const afterAnswer: ThinkingSegment = {
  iteration: 2,
  text: 'Searching shops nearby',
  isComplete: false,
  recordedAt: '2026-10-04T23:45:00+00:00',
};

describe('ReasoningWithInteractions follow state', () => {
  it('starts with the latest reasoning showing while the run is in progress', () => {
    const container = document.createElement('div');
    const root = createRoot(container);

    try {
      act(() => {
        root.render(
          <ReasoningWithInteractions segments={[beforeQuestion]} interactions={[]} isLive isRunActive collapseForResponse={false} />,
        );
      });
      expect(container.querySelector('.thinking-segments .thinking-collapse.expanded')).not.toBeNull();
      expect(container.textContent).toContain('Looking up the hotel');
    } finally {
      act(() => root.unmount());
    }
  });

  it('starts folded for a run that has already finished', () => {
    const container = document.createElement('div');
    const root = createRoot(container);

    try {
      act(() => {
        root.render(
          <ReasoningWithInteractions
            segments={[{ ...beforeQuestion, isComplete: true }]}
            interactions={[]}
            isLive={false}
            isRunActive={false}
            collapseForResponse={false}
            runComplete
          />,
        );
      });
      expect(container.querySelector('.thinking-collapse.expanded')).toBeNull();
    } finally {
      act(() => root.unmount());
    }
  });

  it('stays closed once the user closes it, even when the next reasoning block starts', () => {
    const container = document.createElement('div');
    const root = createRoot(container);

    try {
      act(() => {
        root.render(
          <ReasoningWithInteractions segments={[beforeQuestion]} interactions={[waiting]} isLive isRunActive collapseForResponse={false} />,
        );
      });
      act(() => (container.querySelector('.thinking-segments .execution-steps-header') as HTMLElement).click());
      expect(container.querySelector('.thinking-segments .thinking-collapse.expanded')).toBeNull();

      act(() => {
        root.render(
          <ReasoningWithInteractions
            segments={[beforeQuestion, afterAnswer]}
            interactions={[answered]}
            isLive
            isRunActive
            collapseForResponse={false}
          />,
        );
      });
      const tail = container.querySelector('.reasoning-with-interactions > .thinking-segments:last-child');
      expect(tail?.querySelector('.thinking-collapse.expanded')).toBeNull();
    } finally {
      act(() => root.unmount());
    }
  });

  it('carries reasoning that is open past an exchange into the next reasoning block', () => {
    const container = document.createElement('div');
    const root = createRoot(container);

    try {
      act(() => {
        root.render(
          <ReasoningWithInteractions segments={[beforeQuestion]} interactions={[waiting]} isLive isRunActive collapseForResponse={false} />,
        );
      });
      expect(container.querySelector('.thinking-segments .thinking-collapse.expanded')).not.toBeNull();

      act(() => {
        root.render(
          <ReasoningWithInteractions
            segments={[beforeQuestion, afterAnswer]}
            interactions={[answered]}
            isLive
            isRunActive
            collapseForResponse={false}
          />,
        );
      });

      const tail = container.querySelector('.reasoning-with-interactions > .thinking-segments:last-child');
      expect(tail?.textContent).toContain('Reasoning');
      expect(tail?.querySelector('.thinking-collapse.expanded')).not.toBeNull();
      expect(tail?.textContent).toContain('Searching shops nearby');
    } finally {
      act(() => root.unmount());
    }
  });

  describe('a chain of reasoning blocks between approvals', () => {
    const approval = (id: string, askedAt: string): UserInteraction => ({
      ...answered,
      id,
      entryId: `user_interaction_${id}`,
      askedAt,
      respondedAt: askedAt,
    });
    const first = approval('a1', '2026-10-04T23:41:00+00:00');
    const second = approval('a2', '2026-10-04T23:43:00+00:00');
    const third = approval('a3', '2026-10-04T23:45:00+00:00');
    const pass = (iteration: number, minute: number, isComplete: boolean): ThinkingSegment => ({
      iteration,
      text: `Pass ${iteration} text`,
      isComplete,
      recordedAt: `2026-10-04T23:${String(minute).padStart(2, '0')}:00+00:00`,
    });

    function renderChain(
      root: ReturnType<typeof createRoot>,
      passCount: number,
      options: { runComplete?: boolean } = {},
    ) {
      const passes = [pass(1, 40, true), pass(2, 42, true), pass(3, 44, true), pass(4, 46, passCount < 4)].slice(0, passCount);
      const interactions = [first, second, third].slice(0, Math.max(passCount - 1, 0));
      const runComplete = options.runComplete ?? false;
      act(() => {
        root.render(
          <ReasoningWithInteractions
            segments={passes}
            interactions={interactions}
            isLive={!runComplete}
            isRunActive={!runComplete}
            collapseForResponse={false}
            runComplete={runComplete}
          />,
        );
      });
    }

    const openBlocks = (container: HTMLElement) => Array.from(container.querySelectorAll('.thinking-collapse.expanded'));

    it('keeps only the latest block open as each new one arrives', () => {
      const container = document.createElement('div');
      const root = createRoot(container);
      try {
        for (const passCount of [1, 2, 3, 4]) {
          renderChain(root, passCount);
          expect(openBlocks(container)).toHaveLength(1);
          expect(openBlocks(container)[0].textContent).toContain(`Pass ${passCount} text`);
        }
      } finally {
        act(() => root.unmount());
      }
    });

    it('closes the latest block at the end of the run and leaves every block closed', () => {
      const container = document.createElement('div');
      const root = createRoot(container);
      try {
        renderChain(root, 4);
        expect(openBlocks(container)).toHaveLength(1);
        renderChain(root, 4, { runComplete: true });
        expect(openBlocks(container)).toHaveLength(0);
      } finally {
        act(() => root.unmount());
      }
    });

    it('keeps an older block open when the reader opened it, and still follows the latest', () => {
      const container = document.createElement('div');
      const root = createRoot(container);
      try {
        renderChain(root, 3);
        const headers = Array.from(container.querySelectorAll('.reasoning-with-interactions > .thinking-segments .execution-steps-header')) as HTMLElement[];
        act(() => headers[0].click());
        expect(openBlocks(container).map(block => block.textContent)).toEqual([
          expect.stringContaining('Pass 1 text'),
          expect.stringContaining('Pass 3 text'),
        ]);

        renderChain(root, 4);
        expect(openBlocks(container).map(block => block.textContent)).toEqual([
          expect.stringContaining('Pass 1 text'),
          expect.stringContaining('Pass 4 text'),
        ]);

        renderChain(root, 4, { runComplete: true });
        expect(openBlocks(container).map(block => block.textContent)).toEqual([expect.stringContaining('Pass 1 text')]);
      } finally {
        act(() => root.unmount());
      }
    });

    it('does not reopen an older block the reader closed', () => {
      const container = document.createElement('div');
      const root = createRoot(container);
      try {
        renderChain(root, 2);
        const headers = Array.from(container.querySelectorAll('.reasoning-with-interactions > .thinking-segments .execution-steps-header')) as HTMLElement[];
        act(() => headers[headers.length - 1].click());
        expect(openBlocks(container)).toHaveLength(0);
        renderChain(root, 3);
        expect(openBlocks(container)).toHaveLength(0);
      } finally {
        act(() => root.unmount());
      }
    });
  });

  it('folds open reasoning away once the run is complete', () => {
    const container = document.createElement('div');
    const root = createRoot(container);

    try {
      act(() => {
        root.render(
          <ReasoningWithInteractions segments={[beforeQuestion]} interactions={[]} isLive isRunActive collapseForResponse={false} />,
        );
      });
      expect(container.querySelector('.thinking-collapse.expanded')).not.toBeNull();

      act(() => {
        root.render(
          <ReasoningWithInteractions
            segments={[{ ...beforeQuestion, isComplete: true }]}
            interactions={[]}
            isLive={false}
            isRunActive={false}
            collapseForResponse={false}
            runComplete
          />,
        );
      });
      expect(container.querySelector('.thinking-collapse.expanded')).toBeNull();

      act(() => (container.querySelector('.thinking-segments .execution-steps-header') as HTMLElement).click());
      expect(container.querySelector('.thinking-collapse.expanded')).not.toBeNull();
    } finally {
      act(() => root.unmount());
    }
  });
});
