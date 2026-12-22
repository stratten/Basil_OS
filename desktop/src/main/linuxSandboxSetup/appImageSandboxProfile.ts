/** The command-line flag the AppImage launcher passes to run the one-time sandbox setup instead of starting Basil. */
export const LINUX_SANDBOX_SETUP_FLAG = '--basil-linux-sandbox-setup';

/** Where the AppArmor profile for the AppImage is installed. The Debian package's own profile is `/etc/apparmor.d/basil`, so the two never collide. */
export const APPIMAGE_PROFILE_PATH = '/etc/apparmor.d/basil-appimage';

/** Raised whenever the profile text changes. `build/linux/appimage-launcher.sh` greps the installed file for this exact marker, and a test keeps the two in step. */
export const APPIMAGE_PROFILE_VERSION = 1;

export const APPIMAGE_PROFILE_MARKER = `basil-appimage-profile-version: ${APPIMAGE_PROFILE_VERSION}`;

/**
 * The profile that lets the AppImage's Electron binary create the user namespace Chromium's renderer sandbox is built on.
 *
 * An AppImage runs from a folder that is new on every launch (`/tmp/.mount_XXXXXX` for a mounted image, `/tmp/appimage_extracted_XXXXXX` for an extracted one), so the profile attaches by pattern rather than by one fixed path. It is deliberately unconfined apart from `userns`: it confines nothing and only lifts Ubuntu's restriction for a program with this name in those folders. The launcher runs the real program as `basil.bin`.
 */
export function appImageProfileText(): string {
  return [
    `# ${APPIMAGE_PROFILE_MARKER}`,
    '# Installed by Basil so the AppImage can use Chromium\'s renderer sandbox on Ubuntu 23.10 and later.',
    '# To remove it: sudo apparmor_parser -R /etc/apparmor.d/basil-appimage && sudo rm /etc/apparmor.d/basil-appimage',
    'abi <abi/4.0>,',
    'include <tunables/global>',
    '',
    'profile basil-appimage /{tmp/.mount_*,tmp/appimage_extracted_*}/basil.bin flags=(unconfined) {',
    '  userns,',
    '',
    '  include if exists <local/basil-appimage>',
    '}',
    '',
  ].join('\n');
}

/**
 * The program and arguments `pkexec` runs as root to install the profile. The profile text travels as an argument and the shell script is fixed, so nothing is read from the AppImage's own folder while privileged. A profile the kernel rejects is deleted again, so a failed attempt leaves nothing behind.
 */
export function installProfileCommand(): { program: string; args: string[] } {
  const script = 'set -e; umask 022; printf "%s" "$1" > "$2.tmp"; mv "$2.tmp" "$2"; apparmor_parser -r "$2" || { rm -f "$2"; exit 1; }';
  return { program: '/bin/sh', args: ['-c', script, 'basil-setup', appImageProfileText(), APPIMAGE_PROFILE_PATH] };
}

/** What a person can paste into a terminal when the system has no graphical way to ask for the password. */
export function manualInstallInstructions(): string {
  return [
    `sudo tee ${APPIMAGE_PROFILE_PATH} > /dev/null <<'EOF'`,
    appImageProfileText().trimEnd(),
    'EOF',
    `sudo apparmor_parser -r ${APPIMAGE_PROFILE_PATH}`,
  ].join('\n');
}
