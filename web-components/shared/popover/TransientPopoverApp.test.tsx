// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TransientPopoverApp, type TransientPopoverModelItem } from './TransientPopoverApp';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const MODELS: TransientPopoverModelItem[] = [
  { id: 'whisper-api', label: 'Whisper (OpenAI API)', category: 'api' },
  { id: 'whisper-base', label: 'Whisper Base', category: 'local' },
];

function sectionTitles(): string[] {
  return [...container.querySelectorAll('.transient-popover-group-title')].map((node) => node.textContent ?? '');
}

describe('TransientPopoverApp', () => {
  it('lists local models before API models by default', () => {
    act(() => root.render(<TransientPopoverApp payload={{ kind: 'modelPicker', models: MODELS }} onDismiss={() => {}} />));
    expect(sectionTitles()).toEqual(['Local Models', 'API Models']);
  });

  it('follows a supplied category order and marks the selected model', () => {
    act(() =>
      root.render(
        <TransientPopoverApp
          payload={{ kind: 'modelPicker', models: MODELS, selectedModelId: 'whisper-api', categoryOrder: ['api', 'local'] }}
          onDismiss={() => {}}
        />,
      ),
    );
    expect(sectionTitles()).toEqual(['API Models', 'Local Models']);
    const selected = container.querySelector('[aria-selected="true"] .transient-popover-model-label');
    expect(selected?.textContent).toBe('Whisper (OpenAI API)');
  });

  it('reports the chosen model id', () => {
    const onSelectModel = vi.fn();
    act(() =>
      root.render(<TransientPopoverApp payload={{ kind: 'modelPicker', models: MODELS }} onSelectModel={onSelectModel} onDismiss={() => {}} />),
    );
    const option = [...container.querySelectorAll<HTMLButtonElement>('.transient-popover-model-option')].find((node) => node.textContent?.includes('Whisper Base'));
    act(() => option?.click());
    expect(onSelectModel).toHaveBeenCalledWith('whisper-base');
  });

  it('shows a transcription failure with a title and offers Retry only when retry is possible', () => {
    act(() =>
      root.render(<TransientPopoverApp payload={{ kind: 'transcriptionError', errorMessage: 'Error: The audio stream closed.' }} onDismiss={() => {}} />),
    );
    expect(container.querySelector('.transient-popover-error-title')?.textContent).toBe('Transcription failed');
    expect(container.textContent).toContain('Error: The audio stream closed.');
    expect(container.querySelector('button')).toBeNull();

    const onRetry = vi.fn();
    act(() =>
      root.render(
        <TransientPopoverApp payload={{ kind: 'transcriptionError', errorMessage: 'Failed', canRetry: true }} onRetry={onRetry} onDismiss={() => {}} />,
      ),
    );
    const retry = [...container.querySelectorAll('button')].find((node) => node.textContent === 'Retry');
    act(() => retry?.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
