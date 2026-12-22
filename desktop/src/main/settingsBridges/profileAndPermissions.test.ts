import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ dialog: { showMessageBox: vi.fn() } }));

import {
  ProfilePermissionsBridges,
  permissionsSnapshotFromHelper,
  profileFieldsFromBackend,
  profileSaveBodyFromUi,
} from './profileAndPermissions';

describe('profile settings mapping', () => {
  it('maps the backend profile to the page fields with nulls for missing values', () => {
    expect(profileFieldsFromBackend({ full_name: 'Ana Ruiz', default_tone: 'warm', job_title: 7 })).toEqual({
      fullName: 'Ana Ruiz',
      preferredName: null,
      email: null,
      jobTitle: null,
      companyName: null,
      industry: null,
      formality: null,
      tone: 'warm',
      customInstructions: null,
    });
  });

  it('turns blank strings and unknown enum values into nulls when saving', () => {
    const body = profileSaveBodyFromUi({ fullName: '  ', email: 'a@b.co', formality: 'very_formal', tone: 'business' });
    expect(body).toMatchObject({ full_name: null, email: 'a@b.co', default_formality: null, default_tone: 'business' });
    expect(profileSaveBodyFromUi(null)).toBeNull();
  });
});

describe('permissions settings', () => {
  it('reads the five Swift permissions from the helper and never assumes granted', () => {
    expect(
      permissionsSnapshotFromHelper({
        permissions: { microphone: 'granted', accessibility: 'denied', input_monitoring: 'granted', screen_recording: 'not_determined' },
      }),
    ).toEqual({
      microphone: 'granted',
      accessibility: 'denied',
      inputMonitoring: 'granted',
      screenRecording: 'not_determined',
      appleEvents: 'unknown',
    });
    expect(permissionsSnapshotFromHelper(null).microphone).toBe('unknown');
  });

  it('settles a permission request only when the helper reports the change', async () => {
    const emit = vi.fn();
    const forward = vi.fn(async (method: string) =>
      method === 'system.checkPermissions' ? { permissions: { microphone: 'granted' } } : { ok: true },
    );
    const bridges = new ProfilePermissionsBridges({ api: {} as never, emit, forwardToNativeHelper: forward });

    await bridges.handleIntent('settings', 'basilPermissionsApplicationBridge', {
      type: 'requestPermission',
      requestId: 'r1',
      kind: 'microphone',
    });
    expect(forward).toHaveBeenCalledWith('system.requestPermission', { permission: 'microphone' });
    expect(emit).not.toHaveBeenCalled();

    await bridges.onPermissionsChanged('microphone');
    expect(emit).toHaveBeenCalledWith('settings', 'basilPermissionsApplicationBridge', expect.objectContaining({ type: 'snapshot' }));
    expect(emit).toHaveBeenCalledWith('settings', 'basilPermissionsApplicationBridge', {
      type: 'intentResult',
      requestId: 'r1',
      status: 'success',
    });
  });

  it('rejects an unknown permission kind', async () => {
    const emit = vi.fn();
    const bridges = new ProfilePermissionsBridges({ api: {} as never, emit, forwardToNativeHelper: vi.fn() });
    await bridges.handleIntent('settings', 'basilPermissionsApplicationBridge', { type: 'requestPermission', requestId: 'r2', kind: 'calendar' });
    expect(emit).toHaveBeenCalledWith('settings', 'basilPermissionsApplicationBridge', expect.objectContaining({ status: 'error' }));
  });
});
