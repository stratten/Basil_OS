import { createRef } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ConversationTranscript from './ConversationTranscript';

describe('ConversationTranscript find overlay', () => {
  it('draws the overlay beside the scrolling viewport, not inside it', () => {
    const viewportRef = createRef<HTMLDivElement>();
    render(
      <ConversationTranscript
        viewportRef={viewportRef}
        messages={[]}
        loading={false}
        onRetryLoad={vi.fn()}
        onPinnedChange={vi.fn()}
        onCopy={vi.fn()}
        onPreviewArtifact={vi.fn()}
        onViewAllArtifacts={vi.fn()}
        findOverlay={<div data-testid="find-overlay" />}
      />,
    );
    const overlay = screen.getByTestId('find-overlay');
    const viewport = viewportRef.current!;
    expect(viewport.className).toContain('chats-message-viewport');
    expect(viewport.contains(overlay)).toBe(false);
    expect(overlay.parentElement).toBe(viewport.parentElement);
    expect(viewport.parentElement?.className).toContain('chats-message-find-host');
  });

  it('renders the same without an overlay', () => {
    const viewportRef = createRef<HTMLDivElement>();
    render(
      <ConversationTranscript
        viewportRef={viewportRef}
        messages={[]}
        loading={false}
        onRetryLoad={vi.fn()}
        onPinnedChange={vi.fn()}
        onCopy={vi.fn()}
        onPreviewArtifact={vi.fn()}
        onViewAllArtifacts={vi.fn()}
      />,
    );
    expect(screen.getByText('Start the conversation below.')).toBeInTheDocument();
  });
});
