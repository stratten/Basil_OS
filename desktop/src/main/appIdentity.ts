/**
 * Basil's bundle identifier, which is the Swift app's `CFBundleIdentifier` and the `appId` in `electron-builder.yml`.
 *
 * Keeping the Swift identifier is what lets an installed copy be replaced in place: macOS ties Keychain access and every privacy grant (microphone, screen recording, accessibility, calendars, contacts) to this identifier together with the signing team, so a different one would make each existing install a new app that asks for everything again.
 */
export const BASIL_BUNDLE_IDENTIFIER = 'com.stratten.basil';
