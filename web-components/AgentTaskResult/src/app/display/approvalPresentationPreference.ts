import { useSyncExternalStore } from 'react';
import { getApprovalPresentationSetting } from '../../services/api';

/** Where a command approval or a question from Basil is shown: in a popup over the task, or embedded at the end of the task itself. */
export type ApprovalPresentation = 'popup' | 'inline';

// The default is the user's setting (Settings under Permissions, backend field approval_presentation), read from the backend when the window starts and again whenever a prompt appears, so a change in Settings reaches an open window. Anything other than "inline" means a popup, which is the long-standing behavior. A reader who moves one chat's prompts between the popup and the task overrides the default for that chat only, until the app quits. Moving them never changes the setting.
let hostDefault: ApprovalPresentation = 'popup';
const chatChoices = new Map<string, ApprovalPresentation>();
const listeners = new Set<() => void>();

function normalize(value: string | undefined | null): ApprovalPresentation {
  return value === 'inline' ? 'inline' : 'popup';
}

function publish() {
  listeners.forEach(listener => listener());
}

export function applyHostApprovalPresentation(value: string | undefined | null): void {
  const next = normalize(value);
  if (next === hostDefault) return;
  hostDefault = next;
  publish();
}

/** Reads the user's default from the backend. A failed read keeps whatever default is already in place, so a prompt is never held up by it. */
export async function refreshApprovalPresentationFromBackend(): Promise<void> {
  try {
    const settings = await getApprovalPresentationSetting();
    applyHostApprovalPresentation(settings.approval_presentation);
  } catch {
    // Keep the current default.
  }
}

/** The presentation for one chat: its own choice if the reader moved its prompts, otherwise the setting. */
export function getApprovalPresentation(chatKey: string): ApprovalPresentation {
  return chatChoices.get(chatKey) ?? hostDefault;
}

/** Moves one chat's prompts, and remembers where they went for that chat. */
export function setApprovalPresentationForChat(chatKey: string, value: ApprovalPresentation): void {
  if (chatChoices.get(chatKey) === value) return;
  chatChoices.set(chatKey, value);
  publish();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** React hook returning where this chat's prompts are shown, re-rendering when the setting or the chat's own choice changes. */
export function useApprovalPresentation(chatKey: string): ApprovalPresentation {
  return useSyncExternalStore(
    subscribe,
    () => getApprovalPresentation(chatKey),
    () => 'popup',
  );
}

/** Test seam: forget the host default and every chat's own choice. */
export function resetApprovalPresentationForTests(): void {
  hostDefault = 'popup';
  chatChoices.clear();
  publish();
}
