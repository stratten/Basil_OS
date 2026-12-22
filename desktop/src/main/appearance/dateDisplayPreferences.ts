/** What every page reads as `window.__basilDateDisplay` and receives through `window.__basilApplyDateDisplay`, matching the Swift host's `DateDisplayPreferences.webPayload`. Pages normalize the values themselves, so an unrecognized one falls back to that field's default. */
export interface DateDisplayPayload {
  style: string;
  dateFormat: string;
  timeFormat: string;
}

export const DEFAULT_DATE_DISPLAY_PAYLOAD: DateDisplayPayload = Object.freeze({
  style: 'relative',
  dateFormat: 'system',
  timeFormat: 'system',
});

/** Reads the payload from the backend's general settings, where the Date & Time settings page saves it. */
export function dateDisplayPayloadFromSettings(settings: Record<string, unknown> | null | undefined): DateDisplayPayload {
  const text = (value: unknown, fallback: string) => (typeof value === 'string' && value.trim() ? value.trim() : fallback);
  return {
    style: text(settings?.date_display_style, DEFAULT_DATE_DISPLAY_PAYLOAD.style),
    dateFormat: text(settings?.date_format, DEFAULT_DATE_DISPLAY_PAYLOAD.dateFormat),
    timeFormat: text(settings?.time_format, DEFAULT_DATE_DISPLAY_PAYLOAD.timeFormat),
  };
}

/** Pushes the payload into a page that is already running. It does nothing in a page that does not use dates, as the Swift host's `applyScriptSource` does. */
export function dateDisplayApplyScript(payload: DateDisplayPayload): string {
  const json = JSON.stringify(payload);
  return `if(window.__basilApplyDateDisplay){window.__basilApplyDateDisplay(${json});}`;
}

interface DateDisplayPreferencesDeps {
  loadGeneralSettings: () => Promise<Record<string, unknown> | null>;
  /** Runs a script in every Basil page that is open, including embedded board tabs and popovers. */
  broadcastScript: (script: string) => void;
}

/**
 * The user's date and time preferences for the whole app. A page created later starts with `payload()` in its bootstrap, so its first paint is already right, and every page that is open is told when the preference changes.
 */
export class DateDisplayPreferences {
  private current: DateDisplayPayload = { ...DEFAULT_DATE_DISPLAY_PAYLOAD };

  constructor(private readonly deps: DateDisplayPreferencesDeps) {}

  payload(): DateDisplayPayload {
    return { ...this.current };
  }

  /** Reloads the preferences from the backend. A failed read keeps what is already known. */
  async refresh(): Promise<void> {
    let settings: Record<string, unknown> | null;
    try {
      settings = await this.deps.loadGeneralSettings();
    } catch {
      return;
    }
    if (settings) this.update(dateDisplayPayloadFromSettings(settings));
  }

  /** Takes general settings that were just read or saved. */
  applySettings(settings: Record<string, unknown>): void {
    this.update(dateDisplayPayloadFromSettings(settings));
  }

  private update(next: DateDisplayPayload): void {
    const previous = this.current;
    if (previous.style === next.style && previous.dateFormat === next.dateFormat && previous.timeFormat === next.timeFormat) return;
    this.current = next;
    this.deps.broadcastScript(dateDisplayApplyScript(next));
  }
}
