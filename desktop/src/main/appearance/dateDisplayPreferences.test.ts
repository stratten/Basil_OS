import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_DATE_DISPLAY_PAYLOAD,
  DateDisplayPreferences,
  dateDisplayApplyScript,
  dateDisplayPayloadFromSettings,
} from './dateDisplayPreferences';

describe('date display preferences', () => {
  it('reads the saved general settings, and defaults any field that is missing or blank', () => {
    expect(dateDisplayPayloadFromSettings({ date_display_style: 'absolute', date_format: 'dmy', time_format: '24h' })).toEqual({
      style: 'absolute',
      dateFormat: 'dmy',
      timeFormat: '24h',
    });
    expect(dateDisplayPayloadFromSettings({ date_display_style: '  ', date_format: 7 })).toEqual(DEFAULT_DATE_DISPLAY_PAYLOAD);
    expect(dateDisplayPayloadFromSettings(null)).toEqual(DEFAULT_DATE_DISPLAY_PAYLOAD);
  });

  it('builds an apply script that only calls into a page that uses dates', () => {
    const script = dateDisplayApplyScript({ style: 'absolute', dateFormat: 'iso', timeFormat: '24h' });
    expect(script).toBe('if(window.__basilApplyDateDisplay){window.__basilApplyDateDisplay({"style":"absolute","dateFormat":"iso","timeFormat":"24h"});}');
  });

  it('starts pages with the loaded preferences and tells open pages only when they change', async () => {
    const broadcastScript = vi.fn();
    const settings = { date_display_style: 'absolute', date_format: 'dmy', time_format: '24h' };
    const preferences = new DateDisplayPreferences({ loadGeneralSettings: async () => settings, broadcastScript });
    expect(preferences.payload()).toEqual(DEFAULT_DATE_DISPLAY_PAYLOAD);

    await preferences.refresh();
    expect(preferences.payload()).toEqual({ style: 'absolute', dateFormat: 'dmy', timeFormat: '24h' });
    expect(broadcastScript).toHaveBeenCalledTimes(1);

    await preferences.refresh();
    preferences.applySettings(settings);
    expect(broadcastScript).toHaveBeenCalledTimes(1);

    preferences.applySettings({ ...settings, time_format: '12h' });
    expect(broadcastScript).toHaveBeenCalledTimes(2);
    expect(broadcastScript.mock.calls[1][0]).toContain('"timeFormat":"12h"');
  });

  it('keeps what it knows when the backend cannot be read', async () => {
    const broadcastScript = vi.fn();
    const preferences = new DateDisplayPreferences({ loadGeneralSettings: async () => { throw new Error('offline'); }, broadcastScript });
    preferences.applySettings({ date_display_style: 'absolute' });
    await preferences.refresh();
    expect(preferences.payload().style).toBe('absolute');
    expect(broadcastScript).toHaveBeenCalledTimes(1);
  });
});
