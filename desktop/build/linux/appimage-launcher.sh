#!/bin/sh
# The AppImage's `basil`. afterPack.js renames the real Electron program to `basil.bin` and installs this script in its place.
#
# Ubuntu 23.10 and later (kernel.apparmor_restrict_unprivileged_userns=1) lets a program create the user namespace Chromium's renderer sandbox needs only when AppArmor has a profile for it. Without one, Electron aborts before any Basil code runs, so the check has to happen here. When the profile is missing, the real program is started once in a setup mode that explains the need in a Basil dialog and asks the system for the password through pkexec. It never passes --no-sandbox to the app itself.

here="$(dirname "$(readlink -f "$0")")"
real="$here/basil.bin"

restrict_flag=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
profile=/etc/apparmor.d/basil-appimage
# Must equal APPIMAGE_PROFILE_MARKER in src/main/linuxSandboxSetup/appImageSandboxProfile.ts; a test keeps them in step.
marker='basil-appimage-profile-version: 1'

if [ "$(cat "$restrict_flag" 2>/dev/null)" = "1" ] && ! grep -qs -- "$marker" "$profile" 2>/dev/null; then
  "$real" --no-sandbox --basil-linux-sandbox-setup || exit 1
fi

exec "$real" "$@"
