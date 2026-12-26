// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { discardComposerDraft, loadComposerDraft, resetComposerDrafts } from '../../store/composerDraftStore';
import { resetQueuedNotes } from '../../store/queuedNotesStore';
import { setFollowUpComposerCollapsed } from '../../store/followUpComposerViewStore';
import { resetTaskAutoApproveStore } from '../../store/taskAutoApproveStore';

const mocks = vi.hoisted(() => ({
  pauseSession: vi.fn(),
  resumeSession: vi.fn(),
  sendRunMessage: vi.fn(),
  getReasoningModels: vi.fn(),
  pickFiles: vi.fn(),
  holdNoteForFollowUp: vi.fn(),
  trackSentNote: vi.fn(),
  forgetSentNote: vi.fn(),
  getQueuedNotes: vi.fn(),
  cancelQueuedNote: vi.fn(),
  /** What the backend's queue would answer. */
  serverQueue: [] as Array<{ message_id: string; text: string; queued_at: string; attachment_count: number }>,
  /** The note limits the backend would report for the run's model. Absent until a test sets them. */
  serverLimits: null as { max_note_chars: number; warn_note_chars: number } | null,
  filesPicked: null as ((paths: string[]) => void) | null,
  savePastedImages: vi.fn(),
  pastedImagesFailed: null as ((message: string) => void) | null,
  getTaskAutoApprove: vi.fn().mockResolvedValue({ enabled: false }),
  requestTaskAutoApprove: vi.fn(),
  answerTaskAutoApproveConfirmation: vi.fn(),
  confirmationListeners: new Set<(request: { requestId: string; title: string; message: string }) => void>(),
}));

vi.mock('../../services/api', () => ({
  pauseSession: mocks.pauseSession,
  resumeSession: mocks.resumeSession,
  sendRunMessage: mocks.sendRunMessage,
  getReasoningModels: mocks.getReasoningModels,
  getTaskAutoApprove: mocks.getTaskAutoApprove,
  getQueuedNotes: mocks.getQueuedNotes,
  cancelQueuedNote: mocks.cancelQueuedNote,
}));

// A small working stand-in for the real store, which would pull in the whole agent store. It keeps the notes that are waiting for a task to finish, and lets the list read and cancel them.
vi.mock('../../store/lateNoteStore', () => {
  type Held = { id: string; text: string; attachmentCount: number; referencePaths: string[] };
  const none: Held[] = [];
  const held = new Map<string, Held[]>();
  const listeners = new Set<() => void>();
  let counter = 0;
  const publish = () => listeners.forEach(listener => listener());
  return {
    holdNoteForFollowUp: (rootId: string, agentTaskId: string, note: { text: string; referencePaths: string[] }) => {
      mocks.holdNoteForFollowUp(rootId, agentTaskId, note);
      counter += 1;
      held.set(rootId, [...(held.get(rootId) ?? []), { id: `held_${counter}`, text: note.text, attachmentCount: note.referencePaths.length, referencePaths: note.referencePaths }]);
      publish();
    },
    trackSentNote: mocks.trackSentNote,
    forgetSentNote: mocks.forgetSentNote,
    getHeldNotes: (rootId: string) => held.get(rootId) ?? none,
    subscribeHeldNotes: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    cancelHeldNote: (rootId: string, noteId: string) => {
      const entry = (held.get(rootId) ?? []).find(candidate => candidate.id === noteId);
      if (!entry) return undefined;
      held.set(rootId, (held.get(rootId) ?? []).filter(candidate => candidate !== entry));
      publish();
      return { text: entry.text, referencePaths: entry.referencePaths };
    },
    resetHeldNotes: () => {
      held.clear();
      publish();
    },
  };
});

vi.mock('../../store/taskIndependenceStore', () => ({
  useTaskIndependence: () => ({ loaded: true, level: 'independent', defaultLevel: 'independent', pending: false, error: null, setLevel: vi.fn() }),
}));

vi.mock('../../services/bridge', () => ({
  pickFiles: mocks.pickFiles,
  registerFilesPickedHandler: (handler: (paths: string[]) => void) => {
    mocks.filesPicked = handler;
    return () => {
      if (mocks.filesPicked === handler) mocks.filesPicked = null;
    };
  },
  savePastedImages: mocks.savePastedImages,
  registerPastedImagesFailedHandler: (handler: (message: string) => void) => {
    mocks.pastedImagesFailed = handler;
    return () => {
      if (mocks.pastedImagesFailed === handler) mocks.pastedImagesFailed = null;
    };
  },
  requestTaskAutoApprove: mocks.requestTaskAutoApprove,
  answerTaskAutoApproveConfirmation: mocks.answerTaskAutoApproveConfirmation,
  registerTaskAutoApproveConfirmationHandler: (listener: (request: { requestId: string; title: string; message: string }) => void) => {
    mocks.confirmationListeners.add(listener);
    return () => {
      mocks.confirmationListeners.delete(listener);
    };
  },
  registerTaskAutoApproveResultHandler: () => () => {},
}));

let RunControlComposer: typeof import('./RunControlComposer').default;
let resetHeldNotes: () => void;
let resetFollowUpComposerViews: typeof import('../../store/followUpComposerViewStore').resetFollowUpComposerViews;
let isFollowUpComposerCollapsed: typeof import('../../store/followUpComposerViewStore').isFollowUpComposerCollapsed;
let foldFollowUpComposerForRun: typeof import('../../store/followUpComposerViewStore').foldFollowUpComposerForRun;
let unfoldFollowUpComposerAfterRun: typeof import('../../store/followUpComposerViewStore').unfoldFollowUpComposerAfterRun;
let container: HTMLDivElement;
let root: Root;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeAll(async () => {
  RunControlComposer = (await import('./RunControlComposer')).default;
  resetHeldNotes = (await import('../../store/lateNoteStore') as unknown as { resetHeldNotes: () => void }).resetHeldNotes;
  ({
    resetFollowUpComposerViews,
    isFollowUpComposerCollapsed,
    foldFollowUpComposerForRun,
    unfoldFollowUpComposerAfterRun,
  } = await import('../../store/followUpComposerViewStore'));
});

beforeEach(() => {
  [mocks.pauseSession, mocks.resumeSession, mocks.sendRunMessage, mocks.getReasoningModels, mocks.pickFiles, mocks.holdNoteForFollowUp, mocks.trackSentNote, mocks.forgetSentNote, mocks.getQueuedNotes, mocks.cancelQueuedNote].forEach(mock => mock.mockReset());
  mocks.serverQueue = [];
  mocks.serverLimits = null;
  mocks.getQueuedNotes.mockImplementation(async () => ({ notes: mocks.serverQueue, ...(mocks.serverLimits ?? {}) }));
  mocks.cancelQueuedNote.mockResolvedValue({ success: true, status: 'canceled', message_id: 'note-1' });
  resetQueuedNotes();
  resetHeldNotes();
  mocks.filesPicked = null;
  mocks.requestTaskAutoApprove.mockReset();
  resetTaskAutoApproveStore();
  resetComposerDrafts();
  resetFollowUpComposerViews();
  // A run folds its box when it starts. Most tests here are about the open box, so turn-1 starts as one the run has already folded and the reader has opened again. The tests that are about the fold at run start use their own turns.
  foldFollowUpComposerForRun('root-1', 'turn-1');
  setFollowUpComposerCollapsed('root-1', false);
  mocks.pauseSession.mockResolvedValue({ success: true, status: 'pause_requested' });
  mocks.resumeSession.mockResolvedValue({ success: true, status: 'resuming' });
  mocks.sendRunMessage.mockResolvedValue({ success: true, status: 'queued', message_id: 'note-1' });
  mocks.getReasoningModels.mockResolvedValue({
    current_model: 'claude-opus',
    api_models_enabled: true,
    models: [
      { id: 'claude-opus', name: 'claude-opus', display_name: 'Claude Opus', category: 'api' },
      { id: 'Qwen-qwen35-4b-q4km', name: 'Qwen-qwen35-4b-q4km', display_name: 'Qwen 3.5 4B', category: 'local' },
    ],
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const NONE: ReadonlySet<string> = new Set();

function editor(): HTMLDivElement {
  const element = container.querySelector<HTMLDivElement>('[role="textbox"]');
  if (!element) throw new Error('Expected the note box.');
  return element;
}

// jsdom does not implement innerText, which the composer reads in browsers.
function render(mode: 'running' | 'paused', delivered: ReadonlySet<string> = NONE, connectionLost = false) {
  act(() => {
    root.render(
      <RunControlComposer turnTaskId="turn-1" rootTaskId="root-1" mode={mode} deliveredNoteIds={delivered} connectionLost={connectionLost} />,
    );
  });
  const element = editor();
  if (!Object.getOwnPropertyDescriptor(element, 'innerText')) {
    Object.defineProperty(element, 'innerText', { configurable: true, get: () => element.textContent ?? '' });
  }
}

function button(label: string): HTMLButtonElement {
  const match = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!match) throw new Error(`Expected a "${label}" button.`);
  return match;
}

function type(value: string) {
  act(() => {
    editor().textContent = value;
    editor().dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function pressCommandReturn() {
  await act(async () => {
    editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();
  });
}

function pasteImage(target: HTMLElement, files: File[]) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files, getData: () => '' } });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function attach(...paths: string[]) {
  act(() => mocks.filesPicked?.(paths));
}

async function click(target: HTMLButtonElement) {
  await act(async () => {
    target.click();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('RunControlComposer while running', () => {
  it('is the regular rich follow-up box with an icon-only Pause that explains itself in a tooltip', () => {
    render('running');

    expect(container.querySelector('.text-followup .rich-text-composer-toolbar')).not.toBeNull();
    expect(editor().getAttribute('data-placeholder')).toBe('Send Basil a note while it works…');
    const pause = button('Pause');
    expect(pause.textContent).toBe('');
    expect(pause.querySelector('svg')).not.toBeNull();
    expect(pause.title).toBe('Pause after the current step');
    expect(container.querySelector('textarea')).toBeNull();
  });

  it('keeps Send disabled until there is a note', () => {
    render('running');
    expect(button('Send').disabled).toBe(true);
    type('   ');
    expect(button('Send').disabled).toBe(true);
    type('Use the Paris office');
    expect(button('Send').disabled).toBe(false);
  });

  it('sends a note with Command-Return, lists it as queued, and drops it once Basil has read it', async () => {
    render('running');
    type('Use the Paris office');
    await pressCommandReturn();

    expect(mocks.sendRunMessage).toHaveBeenCalledWith('turn-1', 'Use the Paris office', []);
    expect(editor().textContent).toBe('');
    expect(container.querySelector('[aria-label="Notes waiting for Basil"]')?.textContent).toContain('Use the Paris office');
    // The list is animated: it eases open in its own region, and each note carries the key the list animation tells notes apart by.
    expect(container.querySelector('.basil-collapsible-region [aria-label="Notes waiting for Basil"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Notes waiting for Basil"] li')?.getAttribute('data-flip-key')).toBe('note-1');

    render('running', new Set(['note-1']));
    expect(container.querySelector('[aria-label="Notes waiting for Basil"]')).toBeNull();
  });

  it('watches an accepted note so that one the run never read goes out as a follow-up', async () => {
    render('running');
    type('Use the Paris office');
    await pressCommandReturn();

    expect(mocks.trackSentNote).toHaveBeenCalledWith('note-1', 'root-1', 'turn-1', expect.objectContaining({ text: 'Use the Paris office', referencePaths: [] }));
    expect(mocks.holdNoteForFollowUp).not.toHaveBeenCalled();
  });

  it('queues a note as a follow-up when the run had already ended, and lists it as queued meanwhile', async () => {
    mocks.sendRunMessage.mockResolvedValue({ success: false, status: 'run_not_working' });
    render('running');
    attach('/Users/me/Projects');
    type('Also compare 2025');
    await pressCommandReturn();

    expect(mocks.holdNoteForFollowUp).toHaveBeenCalledWith('root-1', 'turn-1', expect.objectContaining({ text: 'Also compare 2025', referencePaths: ['/Users/me/Projects'] }));
    expect(mocks.trackSentNote).not.toHaveBeenCalled();
    expect(editor().textContent).toBe('');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[aria-label="Notes waiting for Basil"]')?.textContent).toContain('Also compare 2025');
  });

  it('does not send an empty note', async () => {
    render('running');
    await pressCommandReturn();
    expect(mocks.sendRunMessage).not.toHaveBeenCalled();
  });

  it('keeps the draft and shows the reason in plain words when the note is refused', async () => {
    mocks.sendRunMessage.mockRejectedValue(new Error('This run is not taking notes right now. (409)'));
    render('running');
    type('Use the Paris office');
    await click(button('Send'));

    expect(container.querySelector('[role="alert"]')?.textContent).toBe('This run is not taking notes right now.');
    expect(editor().textContent).toBe('Use the Paris office');
    expect(container.querySelector('[aria-label="Notes waiting for Basil"]')).toBeNull();
  });

  it('refuses a note over the length limit without calling the server', async () => {
    render('running');
    type('x'.repeat(22_501));
    await click(button('Send'));

    expect(mocks.sendRunMessage).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("This note is about 22,501 characters, and this run's model can take about 22,500 in one note. Shorten it, or attach the text as a file.");
  });

  it('uses the limit the backend reports for the run\'s model, and warns before a note reaches it', async () => {
    mocks.serverLimits = { max_note_chars: 800, warn_note_chars: 320 };
    render('running');
    await act(async () => { await Promise.resolve(); });

    type('x'.repeat(400));
    expect(container.querySelector('.run-control-limit')?.textContent).toContain('a large share of the 800 this run\'s model can take');

    type('x'.repeat(801));
    await click(button('Send'));
    expect(mocks.sendRunMessage).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('can take about 800 in one note');
    expect(container.querySelector('.run-control-limit')).toBeNull();
  });

  it('says nothing about length for a short note', async () => {
    mocks.serverLimits = { max_note_chars: 800, warn_note_chars: 320 };
    render('running');
    await act(async () => { await Promise.resolve(); });

    type('x'.repeat(100));

    expect(container.querySelector('.run-control-limit')).toBeNull();
  });

  it('asks to pause once and says it will pause after the current step', async () => {
    render('running');
    await click(button('Pause'));

    expect(mocks.pauseSession).toHaveBeenCalledWith('turn-1');
    const pausing = button('Pausing after this step');
    expect(pausing.disabled).toBe(true);
    expect(pausing.title).toBe('Pausing after this step');
  });

  it('shows a fallback message when pausing fails without a reason', async () => {
    mocks.pauseSession.mockRejectedValue('network down');
    render('running');
    await click(button('Pause'));

    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Basil could not pause.');
    expect(button('Pause').disabled).toBe(false);
  });
});

describe('RunControlComposer attachments', () => {
  it('saves a pasted image as an attachment instead of drawing it in the note', async () => {
    render('running');
    const png = new File([new Uint8Array(4)], 'shot.png', { type: 'image/png' });

    const event = pasteImage(editor(), [png]);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(event.defaultPrevented).toBe(true);
    expect(mocks.savePastedImages).toHaveBeenCalledTimes(1);
    expect(mocks.savePastedImages.mock.calls[0][0][0]).toMatch(/^data:image\/png;base64,/);
    expect(editor().querySelector('img')).toBeNull();

    attach('/tmp/Basil/task_paste_1.png');
    expect(container.querySelector('.text-followup-references')?.textContent).toContain('task_paste_1.png');
  });

  it('leaves a text-only paste to the note box', () => {
    render('running');
    const event = pasteImage(editor(), []);
    expect(event.defaultPrevented).toBe(false);
    expect(mocks.savePastedImages).not.toHaveBeenCalled();
  });

  it('shows the reason when native could not save the pasted image', () => {
    render('running');
    act(() => mocks.pastedImagesFailed?.('The pasted image data is invalid.'));
    expect(container.querySelector('.attachment-area__error--pasted')?.textContent).toBe('The pasted image data is invalid.');
  });

  it('offers the regular attach button and opens the file picker', async () => {
    render('running');
    await click(button('Attach files or folders'));
    expect(mocks.pickFiles).toHaveBeenCalledTimes(1);
  });

  it('lists picked or dropped paths once each and lets the user remove one', () => {
    render('running');
    attach('/Users/me/Projects', '/Users/me/notes.md');
    attach('/Users/me/Projects');

    const text = () => container.querySelector('.text-followup-references')?.textContent ?? '';
    expect(text()).toContain('Projects');
    expect(text()).toContain('notes.md');
    expect(container.querySelectorAll('.text-followup-references button')).toHaveLength(2);

    act(() => button('Remove Projects').click());
    expect(text()).not.toContain('Projects');
    expect(text()).toContain('notes.md');
  });

  it('draws the shared drop highlight over the composer while a file drag is over it', () => {
    render('running');
    const zone = container.querySelector('[data-run-control-mode="running"]') as HTMLElement;
    expect(zone.classList.contains('attachment-drop-zone')).toBe(true);
    act(() => {
      zone.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));
    });
    expect(container.textContent).toContain('Drop files here');
    act(() => {
      zone.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    });
    expect(container.textContent).not.toContain('Drop files here');
  });

  it('sends the attached paths with the note, shows how many are queued, and clears them', async () => {
    render('running');
    attach('/Users/me/Projects');
    type('Start with this folder');
    await click(button('Send'));

    expect(mocks.sendRunMessage).toHaveBeenCalledWith('turn-1', 'Start with this folder', ['/Users/me/Projects']);
    expect(container.querySelector('.run-control-queued-files')?.textContent).toBe('1 file');
    expect(container.querySelector('.text-followup-references')).toBeNull();
  });

  it('keeps the attachments when the note is refused', async () => {
    mocks.sendRunMessage.mockRejectedValue(new Error('Nope (409)'));
    render('running');
    attach('/Users/me/Projects');
    type('Start with this folder');
    await click(button('Send'));

    expect(container.querySelector('.text-followup-references')?.textContent).toContain('Projects');
  });

  it('keeps attachments across the switch to paused and stops listening when unmounted', () => {
    render('running');
    attach('/Users/me/Projects');
    render('paused');
    expect(container.querySelector('.text-followup-references')?.textContent).toContain('Projects');

    act(() => root.render(<div />));
    expect(mocks.filesPicked).toBeNull();
  });
});

describe('RunControlComposer while paused', () => {
  it('shows one paused state and offers only an icon Resume', () => {
    render('paused');

    expect(container.querySelector('[role="status"]')?.textContent).toBe('Paused');
    expect(editor().getAttribute('data-placeholder')).toBe('Paused. Add a note if you like, then resume…');
    const resume = button('Resume');
    expect(resume.textContent).toBe('');
    expect(resume.title).toBe('Resume (⌘↩)');
    expect(container.querySelector('button[aria-label="Pause"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Send"]')).toBeNull();
  });

  it('resumes with the optional note and then locks the box', async () => {
    render('paused');
    type('Skip the PDF');
    expect(button('Resume').title).toBe('Resume with your note (⌘↩)');
    await click(button('Resume'));

    expect(mocks.resumeSession).toHaveBeenCalledWith('turn-1', 'Skip the PDF', []);
    expect(button('Resume').disabled).toBe(true);
    expect(editor().getAttribute('contenteditable')).toBe('false');
  });

  it('resumes without a note when the box is empty', async () => {
    render('paused');
    await pressCommandReturn();

    expect(mocks.resumeSession).toHaveBeenCalledWith('turn-1', undefined, []);
  });

  it('can resume with only an attached file and no typed note', async () => {
    render('paused');
    attach('/Users/me/Projects');
    expect(button('Resume').title).toBe('Resume with your note (⌘↩)');
    await click(button('Resume'));

    expect(mocks.resumeSession).toHaveBeenCalledWith('turn-1', undefined, ['/Users/me/Projects']);
  });

  it('lets the user try again when resuming is refused', async () => {
    mocks.resumeSession.mockRejectedValue(new Error('This run is already resuming. (409)'));
    render('paused');
    await click(button('Resume'));

    expect(container.querySelector('[role="alert"]')?.textContent).toBe('This run is already resuming.');
    expect(button('Resume').disabled).toBe(false);
  });

  it('keeps an unsent draft when the run pauses underneath it', () => {
    render('running');
    type('Remember the Paris office');

    render('paused');

    expect(editor().textContent).toBe('Remember the Paris office');
    expect(button('Resume').title).toBe('Resume with your note (⌘↩)');
  });
});

describe('RunControlComposer after a lost connection', () => {
  const switchToggle = () => {
    const match = [...container.querySelectorAll<HTMLButtonElement>('button.run-control-switch-toggle')][0];
    if (!match) throw new Error('Expected the model switch toggle.');
    return match;
  };

  async function flush() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('says the connection was lost instead of claiming a pause, and resumes with the same model by default', async () => {
    render('paused', NONE, true);

    expect(container.querySelector('[role="status"]')?.textContent).toBe('Connection lost');
    expect(container.querySelector('[role="status"]')?.classList.contains('run-control-status--connection-lost')).toBe(true);
    expect(editor().getAttribute('data-placeholder')).toContain('Basil lost its connection');
    expect(switchToggle().textContent).toBe('Continue with a different model…');
    expect(mocks.getReasoningModels).not.toHaveBeenCalled();

    await click(button('Resume'));

    expect(mocks.resumeSession).toHaveBeenCalledWith('turn-1', undefined, []);
  });

  it('keeps a user pause free of the model switch', () => {
    render('paused');

    expect(container.querySelector('.run-control-switch-toggle')).toBeNull();
    expect(container.querySelector('.run-control-switch-note')).toBeNull();
  });

  it('asks for a model first, explains the new limited run, and then resumes with the chosen model', async () => {
    render('paused', NONE, true);

    await click(switchToggle());
    await flush();

    expect(mocks.getReasoningModels).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.run-control-switch-note')?.textContent).toContain('new, more limited run');
    expect(button('Resume').disabled).toBe(true);
    expect(button('Resume').title).toBe('Choose a model to continue with');

    await click(button('Model to continue with'));
    const option = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find(candidate => candidate.textContent?.includes('Qwen 3.5 4B'));
    if (!option) throw new Error('Expected the local model in the menu.');
    await click(option);

    expect(button('Resume').disabled).toBe(false);
    await click(button('Resume'));

    expect(mocks.resumeSession).toHaveBeenCalledWith('turn-1', undefined, [], 'Qwen-qwen35-4b-q4km');
  });

  it('goes back to the same model when the user changes their mind', async () => {
    render('paused', NONE, true);
    await click(switchToggle());
    await flush();
    expect(switchToggle().textContent).toBe('Use the same model');

    await click(switchToggle());

    expect(switchToggle().textContent).toBe('Continue with a different model…');
    expect(container.querySelector('.run-control-switch-note')).toBeNull();
    expect(button('Resume').disabled).toBe(false);
    await click(button('Resume'));
    expect(mocks.resumeSession).toHaveBeenCalledWith('turn-1', undefined, []);
  });
});

describe('RunControlComposer fold', () => {
  const bar = () => container.querySelector<HTMLButtonElement>('button.text-followup-bar');
  const region = () => container.querySelector<HTMLElement>('.basil-collapsible-region');
  const foldButton = () => button('Collapse the note box');

  it('is open by default, with the fold arrow in the toolbar and no bar', () => {
    render('running');

    expect(bar()).toBeNull();
    expect(region()?.hasAttribute('inert')).toBe(false);
    expect(foldButton().getAttribute('aria-expanded')).toBe('true');
  });

  it('folds to one bar with Pause beneath it, and the run can still be paused', async () => {
    render('running');
    act(() => foldButton().click());

    expect(bar()?.textContent).toContain('Note for Basil');
    expect(bar()?.getAttribute('aria-expanded')).toBe('false');
    expect(region()?.hasAttribute('inert')).toBe(true);
    const row = container.querySelector('.run-control-collapsed-actions');
    expect(row?.querySelector('button[aria-label="Pause"]')).not.toBeNull();
    expect(document.activeElement).toBe(bar());

    await click(row!.querySelector<HTMLButtonElement>('button[aria-label="Pause"]')!);
    expect(mocks.pauseSession).toHaveBeenCalledWith('turn-1');
    expect(row?.querySelector('button[aria-label="Pausing after this step"]')).not.toBeNull();
  });

  it('opens again from the bar, puts the cursor in the box, and keeps the draft typed before folding', () => {
    render('running');
    type('Use the Paris office');
    act(() => foldButton().click());
    expect(bar()?.textContent).toContain('Draft: Use the Paris office');

    act(() => bar()!.click());

    expect(bar()).toBeNull();
    expect(container.querySelector('.run-control-collapsed-actions')).toBeNull();
    expect(editor().textContent).toBe('Use the Paris office');
    expect(document.activeElement).toBe(editor());
  });

  it('keeps one Pause the reader can reach in each state', () => {
    render('running');
    expect(container.querySelectorAll('button[aria-label="Pause"]')).toHaveLength(1);
    act(() => foldButton().click());
    expect(container.querySelectorAll('.run-control-collapsed-actions button[aria-label="Pause"]')).toHaveLength(1);
  });

  it('shares the fold with the follow-up box through the chain, so it stays folded when the run finishes', () => {
    render('running');
    act(() => foldButton().click());

    expect(isFollowUpComposerCollapsed('root-1')).toBe(true);
    expect(isFollowUpComposerCollapsed('turn-1')).toBe(false);
  });

  it('opens by itself when the run pauses, without taking focus, and offers no fold while paused', () => {
    render('running');
    act(() => foldButton().click());
    (document.activeElement as HTMLElement | null)?.blur();

    render('paused');

    expect(bar()).toBeNull();
    expect(region()?.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).not.toBe(editor());
    expect(container.querySelector('button[aria-label="Collapse the note box"]')).toBeNull();
    expect(button('Resume').disabled).toBe(false);
  });

  it('folds again when the run resumes, because the reader asked for it folded', () => {
    render('running');
    act(() => foldButton().click());
    render('paused');
    render('running');

    expect(bar()).not.toBeNull();
  });

  it('falls back to the turn when no chain is given', () => {
    act(() => {
      root.render(<RunControlComposer turnTaskId="turn-9" mode="running" deliveredNoteIds={NONE} />);
    });
    act(() => foldButton().click());

    expect(isFollowUpComposerCollapsed('turn-9')).toBe(true);
  });
});

describe('RunControlComposer folds when a run starts', () => {
  const bar = () => container.querySelector<HTMLButtonElement>('button.text-followup-bar');
  const region = () => container.querySelector<HTMLElement>('.basil-collapsible-region');

  function renderTurn(turnTaskId: string, mode: 'running' | 'paused' | 'awaiting' = 'running', rootTaskId = 'root-run') {
    act(() => {
      root.render(<RunControlComposer turnTaskId={turnTaskId} rootTaskId={rootTaskId} mode={mode} deliveredNoteIds={NONE} />);
    });
  }

  it('is folded to the bar as soon as a run starts, without taking focus', () => {
    renderTurn('turn-start');

    expect(bar()).not.toBeNull();
    expect(region()?.hasAttribute('inert')).toBe(true);
    expect(isFollowUpComposerCollapsed('root-run')).toBe(true);
    expect(document.activeElement).not.toBe(bar());
    expect(container.querySelector('.run-control-collapsed-actions button[aria-label="Pause"]')).not.toBeNull();
  });

  it('opens from the bar when the reader wants to steer, and does not fold again over that choice', () => {
    renderTurn('turn-start');
    act(() => bar()!.click());
    expect(bar()).toBeNull();

    renderTurn('turn-start', 'paused');
    renderTurn('turn-start', 'running');
    expect(bar()).toBeNull();
  });

  it('does not fold again when the same turn remounts, as it does after an approval prompt takes its place', () => {
    renderTurn('turn-start');
    act(() => bar()!.click());
    act(() => root.render(null));

    renderTurn('turn-start');
    expect(bar()).toBeNull();
    expect(isFollowUpComposerCollapsed('root-run')).toBe(false);
  });

  it('folds again when a follow-up starts a new turn in the same chain', () => {
    renderTurn('turn-start');
    act(() => bar()!.click());
    expect(isFollowUpComposerCollapsed('root-run')).toBe(false);

    renderTurn('turn-next');
    expect(isFollowUpComposerCollapsed('root-run')).toBe(true);
    expect(bar()).not.toBeNull();
  });

  it('leaves a box that is paused, or parked on a question, open', () => {
    renderTurn('turn-paused', 'paused');
    expect(isFollowUpComposerCollapsed('root-run')).toBe(false);
    expect(bar()).toBeNull();

    renderTurn('turn-asking', 'awaiting');
    expect(isFollowUpComposerCollapsed('root-run')).toBe(false);
  });

  it('keeps a box the reader had already folded as theirs: the run does not claim it', () => {
    setFollowUpComposerCollapsed('root-run', true);
    renderTurn('turn-start');

    expect(isFollowUpComposerCollapsed('root-run')).toBe(true);
    expect(unfoldFollowUpComposerAfterRun('root-run')).toBe(false);
    expect(isFollowUpComposerCollapsed('root-run')).toBe(true);
  });

  it('keeps the unsent draft visible on the bar while the run has the box folded', () => {
    renderTurn('turn-start');
    act(() => bar()!.click());
    const element = editor();
    // jsdom does not implement innerText, which the composer reads in browsers.
    Object.defineProperty(element, 'innerText', { configurable: true, get: () => element.textContent ?? '' });
    act(() => {
      element.textContent = 'Use the Paris office';
      element.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => root.render(null));

    renderTurn('turn-next');
    expect(bar()?.textContent).toContain('Use the Paris office');
  });
});

describe('RunControlComposer keeps what was typed', () => {
  // A prompt that takes the box's place, or a switch to another task, unmounts it; showing it again mounts a fresh one.
  function takeAway() {
    act(() => root.render(null));
  }
  function renderFor(rootTaskId: string | undefined, turnTaskId = 'turn-1', mode: 'running' | 'paused' = 'running') {
    act(() => {
      root.render(<RunControlComposer turnTaskId={turnTaskId} rootTaskId={rootTaskId} mode={mode} deliveredNoteIds={NONE} />);
    });
    const element = editor();
    if (!Object.getOwnPropertyDescriptor(element, 'innerText')) {
      Object.defineProperty(element, 'innerText', { configurable: true, get: () => element.textContent ?? '' });
    }
  }
  function typeHtml(html: string) {
    act(() => {
      editor().innerHTML = html;
      editor().dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  it('puts the note back, formatting included, after a prompt took the box away', () => {
    renderFor('root-1');
    typeHtml('Use the <b>newer</b> file');

    takeAway();
    renderFor('root-1');

    expect(editor().innerHTML).toBe('Use the <b>newer</b> file');
    expect(button('Send').disabled).toBe(false);
  });

  it('shows the restored note as the draft on a folded box', () => {
    renderFor('root-1');
    typeHtml('Skip the second folder');
    takeAway();
    act(() => setFollowUpComposerCollapsed('root-1', true));
    renderFor('root-1');

    expect(container.querySelector('.text-followup-bar-draft')?.textContent).toBe('Draft: Skip the second folder');
  });

  it('restores attached files', () => {
    renderFor('root-1');
    attach('/tmp/Plan.txt');
    expect(container.textContent).toContain('Plan.txt');

    takeAway();
    renderFor('root-1');

    expect(container.textContent).toContain('Plan.txt');
  });

  it('keeps each task its own note', () => {
    renderFor('root-a', 'turn-a');
    typeHtml('for task A');
    takeAway();
    renderFor('root-b', 'turn-b');
    expect(editor().innerHTML).toBe('');
    typeHtml('for task B');

    takeAway();
    renderFor('root-a', 'turn-a');
    expect(editor().innerHTML).toBe('for task A');
    takeAway();
    renderFor('root-b', 'turn-b');
    expect(editor().innerHTML).toBe('for task B');
  });

  it('stages the note and its attachments in the same draft the follow-up box reads, so they are waiting when the run finishes', () => {
    renderFor('root-1');
    typeHtml('a note for the running turn');
    attach('/tmp/Plan.txt');

    expect(loadComposerDraft('follow-up', 'root-1')?.html).toBe('a note for the running turn');
    expect(loadComposerDraft('follow-up', 'root-1')?.referencePaths).toEqual(['/tmp/Plan.txt']);
    expect(loadComposerDraft('note', 'root-1')).toBeUndefined();
  });

  it('empties itself, text and attachments, when the shared draft is discarded because a follow-up was sent another way', () => {
    renderFor('root-1');
    typeHtml('answered by voice instead');
    attach('/tmp/Plan.txt');
    expect(container.textContent).toContain('Plan.txt');

    act(() => discardComposerDraft('follow-up', 'root-1'));

    expect(editor().innerHTML).toBe('');
    expect(container.textContent).not.toContain('Plan.txt');
    expect(loadComposerDraft('follow-up', 'root-1')).toBeUndefined();
  });

  it('ignores a discard for another chain', () => {
    renderFor('root-1');
    typeHtml('keep this');

    act(() => discardComposerDraft('follow-up', 'root-2'));

    expect(editor().innerHTML).toBe('keep this');
  });

  it('starts empty after the note is sent', async () => {
    renderFor('root-1');
    typeHtml('Send this');
    await pressCommandReturn();
    expect(mocks.sendRunMessage).toHaveBeenCalledOnce();

    takeAway();
    renderFor('root-1');

    expect(editor().innerHTML).toBe('');
  });

  it('keeps the note when sending it is refused', async () => {
    mocks.sendRunMessage.mockRejectedValue(new Error('Basil is busy (409)'));
    renderFor('root-1');
    typeHtml('Try again later');
    await pressCommandReturn();

    takeAway();
    renderFor('root-1');

    expect(editor().innerHTML).toBe('Try again later');
  });

  it('starts empty after the run is resumed with a note', async () => {
    renderFor('root-1', 'turn-1', 'paused');
    typeHtml('Carry on from step three');
    await pressCommandReturn();
    expect(mocks.resumeSession).toHaveBeenCalledOnce();

    takeAway();
    renderFor('root-1', 'turn-1', 'paused');

    expect(editor().innerHTML).toBe('');
  });

  it('does not bring back text the reader deleted', () => {
    renderFor('root-1');
    typeHtml('Something');
    typeHtml('');

    takeAway();
    renderFor('root-1');

    expect(editor().innerHTML).toBe('');
  });

  it('keeps the note when the chain is identified by its root once that is known', () => {
    renderFor(undefined, 'turn-9');
    typeHtml('Typed before the root was known');
    renderFor('chain-root', 'turn-9');

    takeAway();
    renderFor('chain-root', 'turn-9');

    expect(editor().innerHTML).toBe('Typed before the root was known');
  });
});

describe('RunControlComposer Stop beside Pause', () => {
  function renderWithStop(isCanceling = false, withCancelHandler = true) {
    const onCancelRunning = withCancelHandler ? vi.fn() : undefined;
    act(() => {
      root.render(
        <RunControlComposer turnTaskId="turn-1" rootTaskId="root-1" mode="running" deliveredNoteIds={NONE} onCancelRunning={onCancelRunning} isCanceling={isCanceling} />,
      );
    });
    return onCancelRunning;
  }

  it('puts an icon Stop immediately left of Pause at the bottom of the note box and calls cancel', async () => {
    const onCancelRunning = renderWithStop();
    const stop = button('Stop');
    const pause = button('Pause');
    expect(stop.textContent).toBe('');
    expect(stop.querySelector('svg')).not.toBeNull();
    expect(stop.nextElementSibling).toBe(pause);
    await click(stop);
    expect(onCancelRunning).toHaveBeenCalledTimes(1);
    expect(mocks.pauseSession).not.toHaveBeenCalled();
  });

  it('disables Stop and calls it Stopping while the cancel is in flight', () => {
    renderWithStop(true);
    const stop = button('Stopping');
    expect(stop.disabled).toBe(true);
  });

  it('shows Stop beside Pause in the folded bar and keeps one Stop in each state', () => {
    renderWithStop();
    expect(container.querySelectorAll('button[aria-label="Stop"]')).toHaveLength(1);
    act(() => button('Collapse the note box').click());
    const row = container.querySelector('.run-control-collapsed-actions')!;
    expect(row.querySelectorAll('button[aria-label="Stop"]')).toHaveLength(1);
    expect(row.querySelector('button[aria-label="Stop"]')?.nextElementSibling).toBe(row.querySelector('button[aria-label="Pause"]'));
  });

  it('has no Stop when no cancel handler is given', () => {
    renderWithStop(false, false);
    expect(container.querySelector('button[aria-label="Stop"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Pause"]')).not.toBeNull();
  });
});


describe('RunControlComposer auto-approve switch', () => {
  function autoApproveSwitch(): HTMLButtonElement | null {
    return container.querySelector<HTMLButtonElement>('button[role="switch"]');
  }

  it.each(['running', 'paused'] as const)('is offered while the run is %s, off by default', (mode) => {
    render(mode);

    const toggle = autoApproveSwitch();
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute('aria-checked')).toBe('false');
    expect(container.querySelector('.rich-text-composer-actions-start')?.contains(toggle)).toBe(true);
  });

  it('is offered while the run waits on a question', () => {
    act(() => {
      root.render(
        <RunControlComposer
          turnTaskId="turn-1"
          rootTaskId="root-1"
          mode="awaiting"
          awaitingCheckpoint={{ checkpoint_id: 'cp-1', prompt: 'How should I proceed?', input_type: 'data' }}
          deliveredNoteIds={NONE}
        />,
      );
    });

    expect(autoApproveSwitch()).not.toBeNull();
  });

  it('stays reachable beside Stop and Pause when the box is folded', () => {
    setFollowUpComposerCollapsed('root-1', true);
    render('running');

    const collapsedActions = container.querySelector('.run-control-collapsed-actions');
    expect(collapsedActions?.querySelector('button[role="switch"]')).not.toBeNull();
    expect(collapsedActions?.querySelector('button[aria-label="Pause"]')).not.toBeNull();
  });

  it("asks native to change the chain's switch, keyed by the chain root", async () => {
    render('running');

    await act(async () => {
      autoApproveSwitch()?.click();
    });

    expect(mocks.requestTaskAutoApprove).toHaveBeenCalledWith({
      requestId: expect.any(String),
      rootTaskId: 'root-1',
      enabled: true,
    });
  });

  it("draws native's question beside the switch, and sends the answer for that request", async () => {
    render('running');
    await act(async () => {
      autoApproveSwitch()?.click();
    });
    const { requestId } = mocks.requestTaskAutoApprove.mock.calls[0][0];

    await act(async () => {
      for (const listener of Array.from(mocks.confirmationListeners)) {
        listener({ requestId, title: 'Approve every command for this task?', message: 'Basil will run every command.' });
      }
    });

    const dialog = document.body.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain('Approve every command for this task?');
    await act(async () => {
      Array.from(dialog!.querySelectorAll('button')).find((button) => button.textContent === 'Cancel')!.click();
    });
    expect(mocks.answerTaskAutoApproveConfirmation).toHaveBeenCalledWith({ requestId, allow: false });
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it.each([true, false])("draws native's question once, from the switch the user can see, when the box is folded=%s", async (folded) => {
    setFollowUpComposerCollapsed('root-1', folded);
    render('running');
    await act(async () => {
      (folded
        ? container.querySelector<HTMLButtonElement>('.run-control-collapsed-actions button[role="switch"]')
        : autoApproveSwitch())?.click();
    });
    const { requestId } = mocks.requestTaskAutoApprove.mock.calls[0][0];

    await act(async () => {
      for (const listener of Array.from(mocks.confirmationListeners)) {
        listener({ requestId, title: 'Approve every command for this task?', message: 'Basil will run every command.' });
      }
    });

    const dialogs = document.body.querySelectorAll('[role="alertdialog"]');
    expect(dialogs).toHaveLength(1);
    const allow = Array.from(dialogs[0].querySelectorAll('button')).find((button) => button.textContent === 'Turn on auto-approve')!;
    // A real click is a mousedown first. A second popover would treat that mousedown as an outside click and cancel the question before the click arrived.
    await act(async () => {
      allow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      allow.click();
    });
    expect(mocks.answerTaskAutoApproveConfirmation).toHaveBeenCalledTimes(1);
    expect(mocks.answerTaskAutoApproveConfirmation).toHaveBeenCalledWith({ requestId, allow: true });
  });

  it('reads the chain\'s switch from the backend so a box that appears later shows it on', async () => {
    mocks.getTaskAutoApprove.mockResolvedValueOnce({ enabled: true });

    await act(async () => {
      root.render(<RunControlComposer turnTaskId="turn-1" rootTaskId="root-1" mode="running" deliveredNoteIds={NONE} />);
    });

    expect(mocks.getTaskAutoApprove).toHaveBeenCalledWith('root-1');
    expect(autoApproveSwitch()?.getAttribute('aria-checked')).toBe('true');
  });
});

describe('RunControlComposer queued notes', () => {
  const queuedList = () => container.querySelector('[aria-label="Notes waiting for Basil"]');

  async function flush() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('shows the notes the backend is holding when the box appears, as in a window opened after they were sent', async () => {
    mocks.serverQueue = [{ message_id: 'note-9', text: 'Sent from the other window', queued_at: '2026-11-20T17:00:00Z', attachment_count: 2 }];
    render('running');
    await flush();

    expect(mocks.getQueuedNotes).toHaveBeenCalledWith('turn-1');
    expect(queuedList()?.textContent).toContain('Sent from the other window');
    expect(container.querySelector('.run-control-queued-files')?.textContent).toBe('2 files');
  });

  it('lists a queued message of decisions by how many and on what, not as the text Basil reads', async () => {
    const text = [
      'These are my decisions on the proposals you attached to checklist items. Check first.',
      'Item 0a1b2c3d: Reply to Dana\nYour question: Send it?\nMy answer: Yes',
      'Item 9f8e7d6c: Archive newsletter\nYour question: Archive it?\nMy answer: No',
    ].join('\n\n');
    mocks.serverQueue = [{ message_id: 'note-9', text, queued_at: '2026-11-20T17:00:00Z', attachment_count: 0 }];
    render('running');
    await flush();

    expect(queuedList()?.textContent).toContain('Your 2 decisions: Reply to Dana, Archive newsletter');
    expect(queuedList()?.textContent).not.toContain('Your question:');
  });

  it('keeps a queued note listed after the reader switches to another task and comes back', async () => {
    render('running');
    type('Use the Paris office');
    await pressCommandReturn();
    mocks.serverQueue = [{ message_id: 'note-1', text: 'Use the Paris office', queued_at: '2026-11-20T17:00:00Z', attachment_count: 0 }];
    expect(queuedList()?.textContent).toContain('Use the Paris office');

    act(() => root.render(<div />));
    expect(queuedList()).toBeNull();

    render('running');
    expect(queuedList()?.textContent).toContain('Use the Paris office');
    await flush();
    expect(queuedList()?.textContent).toContain('Use the Paris office');
  });

  it('removes a note from the list when the backend no longer holds it', async () => {
    mocks.serverQueue = [{ message_id: 'note-9', text: 'About to be read', queued_at: '2026-11-20T17:00:00Z', attachment_count: 0 }];
    render('running');
    await flush();
    expect(queuedList()).not.toBeNull();

    mocks.serverQueue = [];
    render('running', new Set(['note-9']));
    await flush();
    expect(queuedList()).toBeNull();
  });

  it('says how many notes are queued on the folded bar', async () => {
    setFollowUpComposerCollapsed('root-1', true);
    mocks.serverQueue = [
      { message_id: 'a', text: 'First', queued_at: '2026-11-20T17:00:00Z', attachment_count: 0 },
      { message_id: 'b', text: 'Second', queued_at: '2026-11-20T17:00:01Z', attachment_count: 0 },
    ];
    act(() => {
      root.render(<RunControlComposer turnTaskId="turn-1" rootTaskId="root-1" mode="running" deliveredNoteIds={NONE} />);
    });
    await flush();

    expect(container.querySelector('.text-followup-bar')?.textContent).toContain('2 notes queued');
  });

  it('takes a queued note back, tells the backend, and puts the words back in the empty box', async () => {
    render('running');
    type('Use the Paris office');
    await pressCommandReturn();
    expect(editor().textContent).toBe('');

    await click(button('Cancel queued note: Use the Paris office'));

    expect(mocks.cancelQueuedNote).toHaveBeenCalledWith('turn-1', 'note-1');
    expect(mocks.forgetSentNote).toHaveBeenCalledWith('note-1');
    expect(queuedList()).toBeNull();
    expect(editor().textContent).toBe('Use the Paris office');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('does not overwrite what is already in the box when a note is taken back', async () => {
    render('running');
    type('First note');
    await pressCommandReturn();
    type('Something new I am writing');

    await click(button('Cancel queued note: First note'));

    expect(editor().textContent).toBe('Something new I am writing');
    expect(queuedList()).toBeNull();
  });

  it('says so when the run read the note first, and refreshes the list', async () => {
    render('running');
    type('Too late');
    await pressCommandReturn();
    mocks.cancelQueuedNote.mockRejectedValue(new Error('Basil has already read that note, so it can no longer be canceled. (409)'));
    mocks.serverQueue = [];

    await click(button('Cancel queued note: Too late'));
    await flush();

    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Basil had already read that note, so it could not be taken back.');
    expect(queuedList()).toBeNull();
    expect(editor().textContent).toBe('');
    expect(mocks.forgetSentNote).not.toHaveBeenCalled();
  });

  it('keeps the note listed and shows the reason when the cancel fails for another reason', async () => {
    render('running');
    type('Still queued');
    await pressCommandReturn();
    mocks.cancelQueuedNote.mockRejectedValue(new Error('Backend is not reachable (503)'));

    await click(button('Cancel queued note: Still queued'));

    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Backend is not reachable');
    expect(queuedList()?.textContent).toContain('Still queued');
    expect(button('Cancel queued note: Still queued').disabled).toBe(false);
  });

  it('takes back a note that is waiting for the task to finish without calling the backend', async () => {
    mocks.sendRunMessage.mockResolvedValue({ success: false, status: 'run_not_working' });
    render('running');
    type('Also compare 2025');
    await pressCommandReturn();
    expect(queuedList()?.textContent).toContain('Also compare 2025');

    await click(button('Cancel queued note: Also compare 2025'));

    expect(mocks.cancelQueuedNote).not.toHaveBeenCalled();
    expect(queuedList()).toBeNull();
    expect(editor().textContent).toBe('Also compare 2025');
  });

  it('lists a note that is waiting for the task to finish after the box is remounted', async () => {
    mocks.sendRunMessage.mockResolvedValue({ success: false, status: 'run_not_working' });
    render('running');
    type('Also compare 2025');
    await pressCommandReturn();

    act(() => root.render(<div />));
    render('running');
    await flush();

    expect(queuedList()?.textContent).toContain('Also compare 2025');
  });
});
