import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationMessageItem } from '../../contracts';
import { CHEVRON_PATH } from '@shared/icons/Chevron';
import ConversationMessageRow from './ConversationMessageRow';

vi.mock('../../services/bridge', () => ({ openExistingAgentTaskWidget: vi.fn() }));

let frameCallbacks: FrameRequestCallback[] = [];

function runFrame(timestamp: number) {
  const callbacks = frameCallbacks;
  frameCallbacks = [];
  act(() => {
    for (const callback of callbacks) callback(timestamp);
  });
}

function assistantMessage(id: string, content: string, metadata: Record<string, unknown> = {}): ConversationMessageItem {
  return { id, role: 'assistant', content, timestamp: '2026-09-30T12:27:00Z', metadata };
}

function renderRow(message: ConversationMessageItem) {
  return render(
    <ConversationMessageRow
      message={message}
      modelDisplayNames={new Map()}
      onCopy={vi.fn()}
      onPreviewArtifact={vi.fn()}
      onViewAllArtifacts={vi.fn()}
    />,
  );
}

function bubbleText(container: HTMLElement): string {
  return (container.querySelector('.conversation-message__body')?.textContent ?? '').trim();
}

describe('ConversationMessageRow streaming', () => {
  beforeEach(() => {
    frameCallbacks = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frameCallbacks.push(callback);
      return frameCallbacks.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reveals a streaming reply on word boundaries and keeps the bubble width stable', () => {
    const content = 'One two three four five six seven eight';
    const { container, rerender } = renderRow(assistantMessage('stream-row-1', content, { streaming: true }));

    expect(container.querySelector('.conversation-message')?.classList.contains('conversation-message--stream-stable')).toBe(true);
    expect(bubbleText(container)).toBe('');

    runFrame(0);
    expect(bubbleText(container)).toBe('One');

    rerender(
      <ConversationMessageRow
        message={assistantMessage('stream-row-1', content, { streaming: false })}
        modelDisplayNames={new Map()}
        onCopy={vi.fn()}
        onPreviewArtifact={vi.fn()}
        onViewAllArtifacts={vi.fn()}
      />,
    );
    for (let frame = 1; frame <= 30 && frameCallbacks.length > 0; frame += 1) runFrame(frame * 100);

    expect(bubbleText(container)).toBe(content);
    expect(container.querySelector('.conversation-message')?.classList.contains('conversation-message--stream-stable')).toBe(true);
  });

  it('renders a reply that was complete at mount immediately and without the stable-width class', () => {
    const { container } = renderRow(assistantMessage('history-row-1', 'Complete history reply'));

    expect(bubbleText(container)).toBe('Complete history reply');
    expect(container.querySelector('.conversation-message')?.classList.contains('conversation-message--stream-stable')).toBe(false);
    expect(frameCallbacks).toHaveLength(0);
  });
});

describe('ConversationMessageRow Thinking toggle', () => {
  it('uses the shared stroked chevron rather than a filled triangle', () => {
    renderRow(assistantMessage('thinking-row-1', 'Answer', { thinking: 'Reasoning steps' }));

    const toggle = screen.getByRole('button', { name: /View thinking/ });
    const svg = toggle.querySelector('.chats-thinking-chevron svg') as SVGElement | null;
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('fill')).toBe('none');
    expect(svg?.getAttribute('stroke')).toBe('var(--secondary, #33559b)');
    expect(svg?.querySelector('path')?.getAttribute('d')).toBe(CHEVRON_PATH);
    expect(svg?.style.transform).toBe('rotate(-90deg)');
    expect(toggle.textContent ?? '').not.toMatch(/[\u25B6\u25B8\u25BA\u25BC\u25BE]/);

    fireEvent.click(toggle);

    const expandedSvg = toggle.querySelector('.chats-thinking-chevron svg') as SVGElement | null;
    expect(expandedSvg?.style.transform).toBe('rotate(0deg)');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Reasoning steps')).toBeTruthy();
  });
});

describe('ConversationMessageRow loading placeholder', () => {
  it('shows the processing bubble beside Thinking instead of pulsing dots', () => {
    const { container } = renderRow(assistantMessage('loading-row-1', '', { loading: true }));

    expect(screen.getByRole('status', { name: 'Thinking' })).toBeTruthy();
    expect(container.querySelector('.chats-thinking-placeholder canvas')).not.toBeNull();
    expect(container.querySelector('.chats-pulsing-dots')).toBeNull();
  });
});

describe('ConversationMessageRow search anchor', () => {
  it('exposes the message id so a sidebar search can scroll to and mark the row', () => {
    const { container } = renderRow(assistantMessage('anchor-row-1', 'Plan the Lisbon offsite'));

    expect(container.querySelector('article')?.getAttribute('data-message-id')).toBe('anchor-row-1');
  });
});

describe('ConversationMessageRow card presentation', () => {
  it('draws a Basil reply as a card with a Basil header band that holds the copy buttons, and leaves the footer to the time', () => {
    const { container } = renderRow(assistantMessage('card-row-1', 'The answer is 42.'));

    const bubble = container.querySelector('.conversation-message__bubble')!;
    expect(container.querySelector('.conversation-message--card')).not.toBeNull();
    expect(container.querySelector('.conversation-message__icon')).toBeNull();
    expect(bubble.querySelector('.conversation-message__band-label')?.textContent).toBe('Basil');
    expect(bubble.querySelector('.conversation-message__band')?.querySelectorAll('button')).toHaveLength(2);
    expect(bubble.querySelector('.conversation-message__body')?.textContent).toContain('The answer is 42.');
    expect(container.querySelector('.conversation-message__footer button')).toBeNull();
    expect(container.querySelector('.conversation-message__footer time')).not.toBeNull();
  });

  it('shows no copy buttons while the reply is still loading', () => {
    const { container } = renderRow(assistantMessage('card-row-2', '', { loading: true }));
    expect(container.querySelector('.conversation-message__band button')).toBeNull();
  });

  it('draws the person turn as a plain bubble with no band and no chip', () => {
    const { container } = renderRow({ id: 'user-row-1', role: 'user', content: 'Hello', timestamp: '2026-09-30T12:27:00Z', metadata: {} });
    expect(container.querySelector('.conversation-message--user.conversation-message--card')).not.toBeNull();
    expect(container.querySelector('.conversation-message__band')).toBeNull();
    expect(container.querySelector('.conversation-message__icon')).toBeNull();
    expect(container.querySelector('.conversation-message__bubble')?.textContent).toContain('Hello');
  });

  it('keeps the thinking text mounted but folded until it is opened, so it opens with a smooth height', () => {
    const { container } = renderRow(assistantMessage('card-row-3', 'Done.', { thinking: 'Weighing the options.' }));
    const region = container.querySelector('.chats-thinking .basil-collapsible-region')!;
    expect(region.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /view thinking/i }));
    expect(container.querySelector('.chats-thinking .basil-collapsible-region')?.getAttribute('aria-hidden')).toBeNull();
    expect(container.querySelector('.chats-thinking')?.textContent).toContain('Weighing the options.');
  });
});

describe('ConversationMessageRow model substitution', () => {
  const substitution = {
    requested_model_id: 'llama-3.3-70b-versatile',
    answered_model_id: 'claude-sonnet-5-5',
    reason: 'API key required for llama-3.3-70b-versatile but not available',
  };
  const displayNames = new Map([
    ['llama-3.3-70b-versatile', 'Groq Llama 3.3 70N'],
    ['claude-sonnet-5-5', 'Claude Sonnet 5.5 (Anthropic)'],
  ]);

  function renderWithNames(message: ConversationMessageItem) {
    return render(
      <ConversationMessageRow
        message={message}
        modelDisplayNames={displayNames}
        onCopy={vi.fn()}
        onPreviewArtifact={vi.fn()}
        onViewAllArtifacts={vi.fn()}
      />,
    );
  }

  it('says which model was unavailable, why, and which model wrote the reply', () => {
    renderWithNames({
      ...assistantMessage('substituted-1', 'Hello', { model_substitution: substitution }),
      model_id: 'llama-3.3-70b-versatile',
    });

    const note = screen.getByRole('note');
    expect(note.textContent).toBe(
      'Groq Llama 3.3 70N was unavailable (API key required for llama-3.3-70b-versatile but not available). This reply was written by Claude Sonnet 5.5 (Anthropic).',
    );
    expect(document.querySelector('time')?.textContent).toContain('Claude Sonnet 5.5 (Anthropic)');
    expect(document.querySelector('time')?.textContent).not.toContain('Groq Llama 3.3 70N');
  });

  it('shows no note and the stored model when nothing was substituted', () => {
    renderWithNames({ ...assistantMessage('plain-1', 'Hello'), model_id: 'claude-sonnet-5-5' });

    expect(screen.queryByRole('note')).toBeNull();
    expect(document.querySelector('time')?.textContent).toContain('Claude Sonnet 5.5 (Anthropic)');
  });

  it('still explains the swap when the answering model is unknown, and ignores malformed metadata', () => {
    const { unmount } = renderWithNames(
      assistantMessage('substituted-2', 'Hello', {
        model_substitution: { requested_model_id: 'llama-3.3-70b-versatile', reason: '' },
      }),
    );
    expect(screen.getByRole('note').textContent).toBe('Groq Llama 3.3 70N was unavailable, so a different model answered.');
    unmount();

    renderWithNames(assistantMessage('malformed-1', 'Hello', { model_substitution: 'nope' }));
    expect(screen.queryByRole('note')).toBeNull();
  });
});
