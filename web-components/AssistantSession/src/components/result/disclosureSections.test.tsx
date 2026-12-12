import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CollapsibleSection } from '../history/CollapsibleSection';
import { ContextSection } from './ContextSection';
import { RequestSection } from './RequestSection';

describe('assistant session disclosure sections ease open and closed', () => {
  it('opens the output history section inside a collapsible region instead of mounting it bare', () => {
    const { container } = render(<CollapsibleSection title="Details"><p>Section body</p></CollapsibleSection>);
    expect(container.querySelector('.basil-collapsible-region')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Details/ }));

    const region = container.querySelector('.basil-collapsible-region');
    expect(region).not.toBeNull();
    expect(region?.querySelector('.assistant-output-history-collapsible__body')?.textContent).toBe('Section body');
  });

  it('opens the context section inside a collapsible region', () => {
    const { container } = render(<ContextSection text="Selected text" />);
    expect(container.querySelector('.assistant-session-result__context-body')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Context/ }));

    expect(container.querySelector('.basil-collapsible-region .assistant-session-result__context-body')?.textContent).toBe('Selected text');
  });

  it('clamps the request through the shared expandable clamp and lifts the clamp on expand', () => {
    const { container } = render(<RequestSection text="A long request" />);
    const content = container.querySelector('.assistant-session-result__request-body .basil-expandable-clamp__content');
    expect(content?.classList.contains('is-clamped')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Request/ }));

    expect(container.querySelector('.basil-expandable-clamp__content')?.classList.contains('is-clamped')).toBe(false);
    expect(screen.getByRole('button', { name: /Request/ }).getAttribute('aria-expanded')).toBe('true');
  });
});
