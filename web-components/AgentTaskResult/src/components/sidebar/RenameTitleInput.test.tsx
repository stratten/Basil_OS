// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RenameTitleInput } from './RenameTitleInput';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('RenameTitleInput', () => {
  let container: HTMLDivElement;
  let root: Root;
  const input = () => container.querySelector<HTMLInputElement>('input')!;
  const press = async (key: string) => act(async () => { input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
  const leave = async () => act(async () => { input().dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });

  function mount(onSubmit = vi.fn().mockResolvedValue(null), onCancel = vi.fn(), initialTitle = 'Old title') {
    act(() => { root.render(<RenameTitleInput initialTitle={initialTitle} onSubmit={onSubmit} onCancel={onCancel} />); });
    return { onSubmit, onCancel };
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('opens focused with the whole title selected and the server length limit on the field', () => {
    mount();
    expect(document.activeElement).toBe(input());
    expect(input().selectionStart).toBe(0);
    expect(input().selectionEnd).toBe('Old title'.length);
    expect(input().maxLength).toBe(120);
    expect(input().getAttribute('aria-label')).toBe('Task name');
  });

  it('saves a changed title once, even though Enter is followed by the field losing focus', async () => {
    const { onSubmit } = mount();
    setInputValue(input(), 'New   title');
    await press('Enter');
    await leave();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith('New title');
  });

  it('saves a changed title when the field loses focus, and cancels an unchanged one', async () => {
    const changed = mount();
    setInputValue(input(), 'Edited');
    await leave();
    expect(changed.onSubmit).toHaveBeenCalledWith('Edited');
    act(() => root.unmount());

    root = createRoot(container);
    const unchanged = mount();
    await leave();
    expect(unchanged.onSubmit).not.toHaveBeenCalled();
    expect(unchanged.onCancel).toHaveBeenCalledTimes(1);
  });

  it('cancels on Escape without saving, and leaving afterwards does not save either', async () => {
    const { onSubmit, onCancel } = mount();
    setInputValue(input(), 'Edited');
    await press('Escape');
    await leave();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('explains a blank title on Enter and puts the old title back when the field is left blank', async () => {
    const onSubmit = vi.fn();
    const { onCancel } = mount(onSubmit);
    setInputValue(input(), '   ');
    await press('Enter');
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Enter a name for this task.');
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(onCancel).not.toHaveBeenCalled();

    await leave();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('clears the message as soon as the person types again', async () => {
    mount();
    setInputValue(input(), '');
    await press('Enter');
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    setInputValue(input(), 'x');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('is disabled while saving, then shows the failure, enables again, takes focus back and allows another try', async () => {
    let fail!: (message: string) => void;
    const onSubmit = vi.fn()
      .mockImplementationOnce(() => new Promise<string | null>(resolve => { fail = resolve; }))
      .mockResolvedValueOnce(null);
    mount(onSubmit);
    setInputValue(input(), 'Edited');
    await press('Enter');
    expect(input().disabled).toBe(true);

    await act(async () => { fail('Could not rename this task. Try again.'); });
    expect(input().disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Could not rename this task. Try again.');
    expect(input().value).toBe('Edited');
    expect(document.activeElement).toBe(input());

    await press('Enter');
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });
});
