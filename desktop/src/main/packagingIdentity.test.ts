import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BASIL_BUNDLE_IDENTIFIER } from './appIdentity';

// The packaged Electron app has to be the same app to macOS as the original Swift host, so installed copies keep their permission grants and update in place: same bundle identifier, same privacy strings, same entitlements. The original values are pinned below from the archived Swift host's Info.plist and Basil.entitlements, which no longer live in the repository.
const repoRoot = path.resolve(__dirname, '..', '..', '..');

const ORIGINAL_BUNDLE_IDENTIFIER = 'com.stratten.basil';

const ORIGINAL_PRIVACY_USAGE_STRINGS: Readonly<Record<string, string>> = {
  NSAccessibilityUsageDescription: 'Basil needs accessibility permission to simulate keystrokes for text insertion and control UI elements for automation.',
  NSAppleEventsUsageDescription: 'Basil needs permission to control other applications for desktop automation.',
  NSAudioCaptureUsageDescription: 'Basil needs audio capture permission to record system audio from other applications.',
  NSCalendarsFullAccessUsageDescription: 'Basil reads your calendar to title and enrich detected meetings.',
  NSCalendarsUsageDescription: 'Basil reads your calendar to title and enrich detected meetings.',
  NSContactsUsageDescription: 'Basil can use your Contacts to identify email recipients and adapt generated drafts to known names and organizations when you enable Contacts personalization.',
  NSMicrophoneUsageDescription: 'Basil needs microphone access to transcribe audio to text.',
  NSScreenCaptureUsageDescription: 'Basil needs screen recording permission to capture window screenshots for OCR text extraction.',
};

const ORIGINAL_ENTITLEMENT_KEYS = [
  'com.apple.security.accessibility',
  'com.apple.security.automation.apple-events',
  'com.apple.security.cs.allow-unsigned-executable-memory',
  'com.apple.security.device.audio-input',
  'com.apple.security.device.camera',
  'com.apple.security.device.input-monitoring',
  'com.apple.security.device.screen-recording',
  'com.apple.security.files.bookmarks.app-scope',
  'com.apple.security.files.downloads.read-write',
  'com.apple.security.files.user-selected.read-write',
  'com.apple.security.network.bonjour',
  'com.apple.security.network.client',
  'com.apple.security.personal-information.addressbook',
  'com.apple.security.personal-information.calendars',
  'com.apple.security.personal-information.input-monitoring',
  'com.apple.security.temporary-exception.apple-events',
  'com.apple.security.temporary-exception.input-monitoring',
  'com.apple.security.temporary-exception.screen-recording',
];

const builderConfig = fs.readFileSync(path.join(repoRoot, 'desktop', 'electron-builder.yml'), 'utf-8');
const electronEntitlements = fs.readFileSync(path.join(repoRoot, 'desktop', 'build', 'mac', 'entitlements.plist'), 'utf-8');

function entitlementKeys(plist: string): string[] {
  return [...plist.matchAll(/<key>(com\.apple\.[^<]+)<\/key>/g)].map((match) => match[1]).sort();
}

describe('packaged app identity matches the original Swift app', () => {
  it('uses the original bundle identifier everywhere the host names itself', () => {
    expect(BASIL_BUNDLE_IDENTIFIER).toBe(ORIGINAL_BUNDLE_IDENTIFIER);
    expect(/^appId: (.+)$/m.exec(builderConfig)?.[1]).toBe(ORIGINAL_BUNDLE_IDENTIFIER);
  });

  it('carries every privacy usage string of the original Info.plist, word for word', () => {
    const keys = Object.keys(ORIGINAL_PRIVACY_USAGE_STRINGS);
    expect(keys.length).toBeGreaterThanOrEqual(8);
    for (const key of keys) {
      expect(new RegExp(`^    ${key}: (.+)$`, 'm').exec(builderConfig)?.[1], key).toBe(ORIGINAL_PRIVACY_USAGE_STRINGS[key]);
    }
  });

  it('declares every entitlement the original app had, and only JIT beyond them', () => {
    const electronKeys = entitlementKeys(electronEntitlements);
    expect(electronKeys.filter((key) => !ORIGINAL_ENTITLEMENT_KEYS.includes(key))).toEqual(['com.apple.security.cs.allow-jit']);
    expect(ORIGINAL_ENTITLEMENT_KEYS.filter((key) => !electronKeys.includes(key))).toEqual([]);
  });

  it('bundles the backend folder and not the unused runtime folders', () => {
    expect(builderConfig).toContain('from: resources/backend');
    expect(builderConfig).toContain('to: backend');
    expect(builderConfig).not.toContain('resources/python-runtime');
    expect(builderConfig).not.toContain('resources/ffmpeg');
  });

  it('ships the Linux AppArmor profile in the Linux package only', () => {
    expect(builderConfig).toContain('from: build/linux/apparmor-basil');
    expect(builderConfig.indexOf('from: build/linux/apparmor-basil')).toBeGreaterThan(builderConfig.indexOf('\nlinux:'));
  });

  it('does not set LSUIElement, which this host would never switch back from', () => {
    expect(/^\s+LSUIElement:/m.test(builderConfig)).toBe(false);
  });
});
