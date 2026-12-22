#!/usr/bin/env bash
set -euo pipefail

# Checks the update archive electron-updater would install: it holds Basil.app at the top level, the app's signature is valid and made by the same Developer ID team as the DMG's app, its code directory hash equals the DMG's app (so it is the notarized build, not a rebuild), it was built from the expected commit, and its updater feed is this repository's update-feed release.
#
# Usage: verify_update_zip.sh <update.zip> <Basil.dmg> [expected 40-character commit SHA]

if [[ $# -lt 2 || $# -gt 3 ]]; then
    echo "Usage: $0 <update.zip> <Basil.dmg> [expected 40-character commit SHA]" >&2
    exit 2
fi

readonly ZIP_PATH="$1"
readonly DMG_PATH="$2"
readonly EXPECTED_COMMIT="${3:-}"

fail() {
    echo "FAIL: $1" >&2
    exit 1
}

[[ -f "$ZIP_PATH" ]] || fail "Update archive not found: $ZIP_PATH"
[[ -f "$DMG_PATH" ]] || fail "DMG not found: $DMG_PATH"

WORK_DIR="$(mktemp -d)"
MOUNT_DIR="$WORK_DIR/dmg"
mkdir -p "$MOUNT_DIR" "$WORK_DIR/zip"
cleanup() {
    hdiutil detach "$MOUNT_DIR" -quiet > /dev/null 2>&1 || true
    rm -rf "$WORK_DIR"
}
trap cleanup EXIT

ditto -x -k "$ZIP_PATH" "$WORK_DIR/zip" || fail "The archive could not be extracted."
entries=("$WORK_DIR/zip"/*)
[[ "${#entries[@]}" -eq 1 && "${entries[0]}" == "$WORK_DIR/zip/Basil.app" ]] || fail "The archive must hold exactly Basil.app at its top level."
readonly ZIP_APP="$WORK_DIR/zip/Basil.app"

hdiutil attach "$DMG_PATH" -nobrowse -readonly -noautoopen -mountpoint "$MOUNT_DIR" -quiet || fail "Could not mount the DMG."
readonly DMG_APP="$MOUNT_DIR/Basil.app"
[[ -d "$DMG_APP" ]] || fail "Basil.app is missing from the DMG."

codesign --verify --deep --strict "$ZIP_APP" > /dev/null 2>&1 || fail "The archived app's code signature is invalid."
echo "PASS: the archived app's signature is valid"

detail_value() {
    codesign --display --verbose=4 "$1" 2>&1 | awk -F= -v key="$2" '$1 == key {print $2; exit}'
}
zip_hash="$(detail_value "$ZIP_APP" CDHash)"
dmg_hash="$(detail_value "$DMG_APP" CDHash)"
[[ -n "$zip_hash" && "$zip_hash" == "$dmg_hash" ]] || fail "The archived app's code directory hash ($zip_hash) differs from the DMG's app ($dmg_hash)."
zip_team="$(detail_value "$ZIP_APP" TeamIdentifier)"
dmg_team="$(detail_value "$DMG_APP" TeamIdentifier)"
[[ -n "$zip_team" && "$zip_team" != "not set" ]] || fail "The archived app has no team identifier, so Squirrel.Mac could not tie an update to the installed app's signer."
[[ "$zip_team" == "$dmg_team" ]] || fail "The archived app's team ($zip_team) differs from the DMG's app ($dmg_team)."
echo "PASS: the archived app is the DMG's app (code directory hash $zip_hash, team $zip_team)"

readonly INFO_PLIST="$ZIP_APP/Contents/Info.plist"
commit="$(/usr/libexec/PlistBuddy -c 'Print :BasilSourceCommit' "$INFO_PLIST" 2>/dev/null)" || fail "The archived app has no BasilSourceCommit."
if [[ -n "$EXPECTED_COMMIT" && "$commit" != "$EXPECTED_COMMIT" ]]; then
    fail "BasilSourceCommit is $commit, but $EXPECTED_COMMIT was expected."
fi
repository="$(/usr/libexec/PlistBuddy -c 'Print :BasilSourceRepository' "$INFO_PLIST" 2>/dev/null)" || fail "The archived app has no BasilSourceRepository."

readonly UPDATE_CONFIG="$ZIP_APP/Contents/Resources/app-update.yml"
[[ -f "$UPDATE_CONFIG" ]] || fail "The archived app has no app-update.yml, so it would never look for updates."
grep -qx "provider: generic" "$UPDATE_CONFIG" || fail "The updater provider is not generic."
grep -qx "url: $repository/releases/download/update-feed" "$UPDATE_CONFIG" || fail "The updater feed is not $repository/releases/download/update-feed: $(grep '^url:' "$UPDATE_CONFIG")"
echo "PASS: built from commit $commit; the updater reads $repository/releases/download/update-feed"
