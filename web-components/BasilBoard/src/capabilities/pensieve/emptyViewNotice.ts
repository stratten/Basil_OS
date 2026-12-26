export interface EmptyViewNoticeInput {
  /** Finished items are hidden right now. */
  hideFinished: boolean;
  /** The view lists only unfinished states, so an item with no work state at all, such as a topic or a person, can never match it. */
  viewListsOpenStatesOnly: boolean;
}

export interface EmptyViewNotice {
  message: string;
  /** The action that lifts the limit the message names: the toolbar's Show finished. */
  actionLabel: string;
}

/** Why an empty view may be empty because of its own state limits, and the one action that lifts them. Null when finished items already show, because then nothing the view limits by state can be the cause. A saved view with its own state list is not covered, since Show finished leaves that list alone. */
export function emptyViewNotice({ hideFinished, viewListsOpenStatesOnly }: EmptyViewNoticeInput): EmptyViewNotice | null {
  if (!hideFinished) return null;
  if (viewListsOpenStatesOnly) {
    return {
      message: 'This view only lists items that are open, in progress, or waiting, so a kind of item with no state at all, such as topics, never matches it. Finished items are hidden too.',
      actionLabel: 'Show finished',
    };
  }
  return { message: 'Finished items are hidden in this view, which may be all there is to show.', actionLabel: 'Show finished' };
}
