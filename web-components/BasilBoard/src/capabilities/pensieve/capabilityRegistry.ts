/** Where a capability is offered in Pensieve. `inspector` is the right-hand sidebar, `menu` is the right-click panel, and rows may add their own tools. */
export type PensieveSurface = 'inspector' | 'menu';

export type CapabilityGroup = 'respond' | 'record' | 'data';

export interface Capability {
  key: string;
  label: string;
  group: CapabilityGroup;
  /** True when the type's own main UI offers this. */
  mainUi: boolean;
  /** Where Pensieve offers it. Empty only when `exclusion` is set. */
  surfaces: readonly PensieveSurface[];
  /** The number of the row in the exclusion register that justifies leaving it out of Pensieve. */
  exclusion?: number;
}

/** The numbers and titles of the exclusion register in `01_Parity_Strategy_Vocabulary_and_Matrix.md`. Adding one needs the owner's agreement. */
export const EXCLUSIONS: Readonly<Record<number, string>> = {
  1: 'Embedded file preview and result rendering on an agent task',
  2: 'Live recording, live transcript, and the audio jobs of a meeting',
  3: 'Editing the fields of an external record',
  4: 'Sending messages to and streaming replies from a conversation',
  5: 'Searching inside one conversation transcript',
  6: 'Renaming a contact or editing its summary',
};

const BOTH: readonly PensieveSurface[] = ['inspector', 'menu'];
const INSPECTOR: readonly PensieveSurface[] = ['inspector'];

export const CAPABILITIES: Readonly<Record<string, readonly Capability[]>> = {
  checklist_item: [
    { key: 'respond', label: 'Reply, stage, or send a decision', group: 'respond', mainUi: true, surfaces: BOTH },
    { key: 'dismiss', label: 'Dismiss', group: 'respond', mainUi: true, surfaces: BOTH },
    { key: 'ask_again', label: 'Ask me again', group: 'respond', mainUi: true, surfaces: BOTH },
    { key: 'edit_fields', label: 'Edit fields', group: 'record', mainUi: true, surfaces: INSPECTOR },
    { key: 'offer_todo', label: 'Offer as To-Do', group: 'record', mainUi: true, surfaces: BOTH },
    { key: 'open_window', label: 'Open in a separate window', group: 'record', mainUi: true, surfaces: BOTH },
    { key: 'archive', label: 'Archive or Restore', group: 'data', mainUi: true, surfaces: BOTH },
    { key: 'remove_link', label: 'Remove link', group: 'data', mainUi: false, surfaces: INSPECTOR },
    { key: 'delete_record', label: 'Delete item', group: 'data', mainUi: true, surfaces: BOTH },
  ],
  agent_task: [
    { key: 'respond', label: 'Reply or follow up', group: 'respond', mainUi: true, surfaces: BOTH },
    { key: 'edit_fields', label: 'Rename', group: 'record', mainUi: true, surfaces: INSPECTOR },
    { key: 'open_window', label: 'Open in a separate window', group: 'record', mainUi: true, surfaces: BOTH },
    { key: 'file_preview', label: 'Embedded result and file preview', group: 'record', mainUi: true, surfaces: [], exclusion: 1 },
    { key: 'archive', label: 'Archive or Unarchive', group: 'data', mainUi: true, surfaces: BOTH },
    { key: 'delete_record', label: 'Delete task', group: 'data', mainUi: true, surfaces: BOTH },
  ],
  todo: [
    { key: 'respond', label: 'Accept, Dismiss, Complete, Reopen, Cancel', group: 'respond', mainUi: true, surfaces: BOTH },
    { key: 'edit_fields', label: 'Edit fields', group: 'record', mainUi: true, surfaces: INSPECTOR },
    { key: 'open_window', label: 'Open in a separate window', group: 'record', mainUi: true, surfaces: BOTH },
    { key: 'delete_record', label: 'Delete To-Do', group: 'data', mainUi: true, surfaces: BOTH },
  ],
  meeting: [
    { key: 'edit_fields', label: 'Edit name, purpose, participants', group: 'record', mainUi: true, surfaces: INSPECTOR },
    { key: 'open_window', label: 'Open (analysis, transcript)', group: 'record', mainUi: true, surfaces: BOTH },
    { key: 'live_and_audio_jobs', label: 'Live recording, transcript, audio jobs', group: 'record', mainUi: true, surfaces: [], exclusion: 2 },
    { key: 'delete_record', label: 'Delete meeting', group: 'data', mainUi: true, surfaces: BOTH },
  ],
  conversation: [
    { key: 'edit_fields', label: 'Rename', group: 'record', mainUi: true, surfaces: INSPECTOR },
    { key: 'open_window', label: 'Open', group: 'record', mainUi: true, surfaces: BOTH },
    { key: 'send_message', label: 'Send a message and stream a reply', group: 'respond', mainUi: true, surfaces: [], exclusion: 4 },
    { key: 'transcript_search', label: 'Search the transcript', group: 'record', mainUi: true, surfaces: [], exclusion: 5 },
    { key: 'clear_messages', label: 'Clear messages', group: 'data', mainUi: true, surfaces: BOTH },
    { key: 'delete_record', label: 'Delete conversation', group: 'data', mainUi: true, surfaces: BOTH },
  ],
  topic: [
    { key: 'edit_fields', label: 'Rename, summary, aliases', group: 'record', mainUi: true, surfaces: INSPECTOR },
    { key: 'remove_from_pensieve', label: 'Remove from Pensieve', group: 'data', mainUi: true, surfaces: BOTH },
  ],
  concept: [
    { key: 'edit_fields', label: 'Rename, summary, aliases', group: 'record', mainUi: true, surfaces: INSPECTOR },
    { key: 'remove_from_pensieve', label: 'Remove from Pensieve', group: 'data', mainUi: true, surfaces: BOTH },
  ],
  contact: [
    { key: 'edit_fields', label: 'Aliases', group: 'record', mainUi: true, surfaces: INSPECTOR },
    { key: 'rename_contact', label: 'Rename or edit the summary', group: 'record', mainUi: true, surfaces: [], exclusion: 6 },
    { key: 'remove_from_pensieve', label: 'Remove from Pensieve', group: 'data', mainUi: true, surfaces: BOTH },
  ],
  custom: [
    { key: 'edit_fields', label: 'Rename, summary, aliases', group: 'record', mainUi: true, surfaces: INSPECTOR },
    { key: 'remove_from_pensieve', label: 'Remove from Pensieve', group: 'data', mainUi: true, surfaces: BOTH },
  ],
  external_record: [
    { key: 'open_window', label: 'Open in the source system', group: 'record', mainUi: true, surfaces: BOTH },
    { key: 'edit_fields', label: 'Edit the record', group: 'record', mainUi: true, surfaces: [], exclusion: 3 },
    { key: 'remove_from_pensieve', label: 'Remove from Pensieve', group: 'data', mainUi: true, surfaces: BOTH },
  ],
};

/** The registry key for an entity type. Types the owner defines themselves share the `custom` entry. */
export function capabilityKeyForEntityType(entityType: string): string {
  return CAPABILITIES[entityType] ? entityType : 'custom';
}

export function capabilitiesFor(entityType: string): readonly Capability[] {
  return CAPABILITIES[capabilityKeyForEntityType(entityType)];
}

/** The capabilities a surface must render for this type, in registry order. */
export function offeredOn(entityType: string, surface: PensieveSurface): readonly Capability[] {
  return capabilitiesFor(entityType).filter(capability => capability.surfaces.includes(surface));
}
