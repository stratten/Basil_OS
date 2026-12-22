#!/usr/bin/env bash
set -euo pipefail

# Prepares, and with --upload publishes, a website release of the Electron-hosted Basil: the Sparkle appcast entry (read by copies installed from the Swift app) and latest-mac.yml (read by Electron copies through electron-updater), beside the DMG and the update zip. This replaces phases 7 and 8 of the archived build_app.sh.
#
# Usage: publish_electron_website_release.sh --output-dir <desktop/release/signed/stamp> --version X.Y.Z [--upload]
#
# --output-dir   The folder build_electron_app.sh printed: Basil.app, Basil-electron-<version>.dmg, and Basil-electron-<version>-arm64-mac.zip. Build it with --notarize, BASIL_SPARKLE_FEED_URL, and BASIL_SPARKLE_PUBLIC_ED_KEY set to the website's feed address (<BASIL_RELEASE_DOWNLOAD_BASE_URL>/appcast.xml) so the app's updater feed is the same folder.
# --version      The version stamped into the app. It must equal the app's CFBundleShortVersionString.
# --upload       Run s3cmd to publish. Without it the script writes the two feed files under build/ and prints the s3cmd commands, publishing nothing.
#
# Environment: BASIL_RELEASE_DOWNLOAD_BASE_URL (public https base, required), BASIL_DO_SPACES_BUCKET (required for --upload), BASIL_RELEASE_NOTES_FILE (otherwise the CHANGELOG.md section for the version), BASIL_APPCAST_PATH and BASIL_UPDATE_MANIFEST_PATH (output locations, default build/appcast.xml and build/latest-mac.yml), BASIL_SPARKLE_SIGN_TOOL and BASIL_SPARKLE_PRIVATE_KEY (read by update_appcast.sh).
#
# The upload order puts each file before the feed that names it, so no feed ever points at a file that is not there yet: the zip, the versioned DMG, Basil-latest.dmg, latest-mac.yml, and appcast.xml last.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd -P)"

fail() {
    echo "Error: $1" >&2
    exit 64
}
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') - $1"; }

OUTPUT_DIR=""
VERSION=""
UPLOAD=false
while [[ $# -gt 0 ]]; do
    case "$1" in
        --output-dir) OUTPUT_DIR="${2:-}"; shift 2 ;;
        --version) VERSION="${2:-}"; shift 2 ;;
        --upload) UPLOAD=true; shift ;;
        -h|--help) sed -n '4,11p' "$0"; exit 0 ;;
        *) fail "unknown argument $1" ;;
    esac
done

[[ -d "$OUTPUT_DIR" ]] || fail "--output-dir must name the folder build_electron_app.sh produced."
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "--version must look like X.Y.Z."
BASE_URL="${BASIL_RELEASE_DOWNLOAD_BASE_URL:-}"
[[ "$BASE_URL" == https://* ]] || fail "set BASIL_RELEASE_DOWNLOAD_BASE_URL to the public https release-download base URL."
BASE_URL="${BASE_URL%/}"
BUCKET="${BASIL_DO_SPACES_BUCKET:-}"
if [[ "$UPLOAD" == true && -z "$BUCKET" ]]; then
    fail "set BASIL_DO_SPACES_BUCKET to the configured s3cmd bucket name before using --upload."
fi

APP_PATH="$OUTPUT_DIR/Basil.app"
DMG_PATH="$OUTPUT_DIR/Basil-electron-$VERSION.dmg"
ZIP_PATH="$OUTPUT_DIR/Basil-electron-$VERSION-arm64-mac.zip"
for required in "$APP_PATH" "$DMG_PATH" "$ZIP_PATH"; do
    [[ -e "$required" ]] || fail "$required is missing; build with build_electron_app.sh --version $VERSION first."
done
INFO_PLIST="$APP_PATH/Contents/Info.plist"
app_version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$INFO_PLIST")"
[[ "$app_version" == "$VERSION" ]] || fail "the app's version is $app_version, not $VERSION."
BUILD_NUMBER="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$INFO_PLIST")"
feed_url="$(/usr/libexec/PlistBuddy -c 'Print :SUFeedURL' "$INFO_PLIST" 2>/dev/null)" || fail "the app has no SUFeedURL; build it with BASIL_SPARKLE_FEED_URL and BASIL_SPARKLE_PUBLIC_ED_KEY set."
[[ "$feed_url" == "$BASE_URL/appcast.xml" ]] || fail "the app's feed is $feed_url, but this release publishes to $BASE_URL/appcast.xml."
grep -qx "url: $BASE_URL" "$APP_PATH/Contents/Resources/app-update.yml" || fail "the app's updater feed is not $BASE_URL."

if [[ -n "${BASIL_RELEASE_NOTES_FILE:-}" ]]; then
    [[ -s "$BASIL_RELEASE_NOTES_FILE" ]] || fail "BASIL_RELEASE_NOTES_FILE points to a missing or empty file: $BASIL_RELEASE_NOTES_FILE"
    RELEASE_NOTES="$(cat "$BASIL_RELEASE_NOTES_FILE")"
else
    RELEASE_NOTES="$("$SCRIPT_DIR/changelog_section.sh" "$VERSION")" || fail "CHANGELOG.md needs a '## $VERSION' section with release-note bullets."
fi
printf '%s\n' "$RELEASE_NOTES" > "$OUTPUT_DIR/release_notes_$VERSION.txt"

APPCAST_PATH="${BASIL_APPCAST_PATH:-$ROOT_DIR/build/appcast.xml}"
MANIFEST_PATH="${BASIL_UPDATE_MANIFEST_PATH:-$ROOT_DIR/build/latest-mac.yml}"
ZIP_ASSET="Basil-$VERSION-arm64-mac.zip"

log "Writing the Sparkle appcast entry for the Swift copies"
"$SCRIPT_DIR/update_appcast.sh" \
    --version "$VERSION" \
    --build "$BUILD_NUMBER" \
    --dmg "$DMG_PATH" \
    --download-url "$BASE_URL/releases/Basil-$VERSION.dmg" \
    --release-notes "$RELEASE_NOTES" \
    --appcast "$APPCAST_PATH"

log "Writing latest-mac.yml for the Electron copies"
"$SCRIPT_DIR/generate_electron_update_manifest.sh" \
    --version "$VERSION" \
    --zip "$ZIP_PATH" \
    --download-url "$BASE_URL/releases/$ZIP_ASSET" \
    --output "$MANIFEST_PATH"

SHOWN_BUCKET="${BUCKET:-<bucket>}"
put_commands=(
    "s3cmd put \"$ZIP_PATH\" s3://$SHOWN_BUCKET/releases/$ZIP_ASSET --acl-public"
    "s3cmd put \"$DMG_PATH\" s3://$SHOWN_BUCKET/releases/Basil-$VERSION.dmg --acl-public"
    "s3cmd put \"$DMG_PATH\" s3://$SHOWN_BUCKET/Basil-latest.dmg --acl-public"
    "s3cmd put \"$MANIFEST_PATH\" s3://$SHOWN_BUCKET/latest-mac.yml --acl-public --mime-type=text/yaml"
    "s3cmd put \"$APPCAST_PATH\" s3://$SHOWN_BUCKET/appcast.xml --acl-public --mime-type=application/xml"
)

if [[ "$UPLOAD" != true ]]; then
    log "Nothing was uploaded. To publish, run these in order (or rerun with --upload):"
    for command_line in "${put_commands[@]}"; do
        log "   $command_line"
    done
    exit 0
fi

command -v s3cmd > /dev/null 2>&1 || fail "s3cmd not found. Install it with: brew install s3cmd, then run: s3cmd --configure"
log "Uploading to s3://$BUCKET"
s3cmd put "$ZIP_PATH" "s3://$BUCKET/releases/$ZIP_ASSET" --acl-public
s3cmd put "$DMG_PATH" "s3://$BUCKET/releases/Basil-$VERSION.dmg" --acl-public
s3cmd put "$DMG_PATH" "s3://$BUCKET/Basil-latest.dmg" --acl-public
s3cmd put "$MANIFEST_PATH" "s3://$BUCKET/latest-mac.yml" --acl-public --mime-type=text/yaml
s3cmd put "$APPCAST_PATH" "s3://$BUCKET/appcast.xml" --acl-public --mime-type=application/xml
log "Published. Feeds: $BASE_URL/appcast.xml and $BASE_URL/latest-mac.yml. Download: $BASE_URL/Basil-latest.dmg"
