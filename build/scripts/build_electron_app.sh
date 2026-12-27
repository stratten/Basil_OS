#!/bin/bash
# Builds, signs, and optionally notarizes the Electron-hosted Basil for macOS.
#
# Usage: build_electron_app.sh --backend <folder> [--version X.Y.Z] [--ad-hoc] [--notarize] [--skip-assets]
#
#   --backend <folder>   A backend folder produced by build_backend.sh, for example build/outputs/<stamp>/backend. It is staged into desktop/resources/backend by scripts/stage-desktop-backend.sh. Pass "staged" to reuse what is already there.
#   --version X.Y.Z      The user-visible version, stamped the way build_app.sh stamps the Swift app. Defaults to the version in desktop/package.json.
#   --ad-hoc             Sign with the ad-hoc identity "-" so the bundle structure can be tested without credentials. Such a bundle cannot be notarized.
#   --notarize           Submit the DMG to Apple's notary service through notarize_app.sh and staple the ticket. Needs a Developer ID identity, BASIL_APPLE_TEAM_ID, and a notarytool keychain profile.
#   --skip-assets        Reuse the web assets, desktop build, and staged resources already on disk.
#
# Without --ad-hoc, BASIL_DEVELOPER_ID_CERT must name the Developer ID Application identity, the same variable build_app.sh reads. BASIL_SOURCE_COMMIT and BASIL_SOURCE_REPOSITORY are stamped into Info.plist when set. BASIL_SPARKLE_FEED_URL and BASIL_SPARKLE_PUBLIC_ED_KEY (both or neither) stamp the Sparkle update keys, and BASIL_SPARKLE_REQUIRE_SIGNED_FEED=1 adds SURequireSignedFeed and SUVerifyUpdateBeforeExtraction.
#
# Output: desktop/release/signed/<stamp>/Basil.app, Basil-electron-<version>.dmg, and Basil-electron-<version>-arm64-mac.zip (the signed app that electron-updater installs). This is deliberately outside build/outputs, where the release workflow expects exactly one Basil.app. When the Sparkle feed URL is set, the app's updater feed is the folder that holds it (the update-feed release), so latest-mac.yml is published beside appcast.xml; without it the app has no update feed.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
SCRIPT_DIR="$REPO_ROOT/build/scripts"
DESKTOP_DIR="$REPO_ROOT/desktop"

BACKEND_SOURCE=""
APP_VERSION=""
AD_HOC=false
NOTARIZE=false
SKIP_ASSETS=false

while [[ $# -gt 0 ]]; do
    case "$1" in
        --backend) BACKEND_SOURCE="${2:-}"; shift 2 ;;
        --version) APP_VERSION="${2:-}"; shift 2 ;;
        --ad-hoc) AD_HOC=true; shift ;;
        --notarize) NOTARIZE=true; shift ;;
        --skip-assets) SKIP_ASSETS=true; shift ;;
        -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
        *) echo "Error: unknown argument $1" >&2; exit 64 ;;
    esac
done

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') - $1"; }

if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "Error: this script builds the macOS app and runs on macOS only." >&2
    exit 69
fi
if [[ -z "$BACKEND_SOURCE" ]]; then
    echo "Error: --backend <folder> is required (or --backend staged)." >&2
    exit 64
fi
if pgrep -fl "build_app.sh|notarytool" >/dev/null 2>&1; then
    echo "Error: a release build or notarization is running; wait for it before packaging." >&2
    exit 75
fi

if [[ "$AD_HOC" == true ]]; then
    if [[ "$NOTARIZE" == true ]]; then
        echo "Error: an ad-hoc signature cannot be notarized; drop --ad-hoc or --notarize." >&2
        exit 64
    fi
    export BASIL_DEVELOPER_ID_CERT="-"
elif [[ -z "${BASIL_DEVELOPER_ID_CERT:-}" ]]; then
    echo "Error: set BASIL_DEVELOPER_ID_CERT to the Developer ID Application identity, or pass --ad-hoc." >&2
    exit 64
fi
if [[ "$NOTARIZE" == true && -z "${BASIL_APPLE_TEAM_ID:-}" ]]; then
    echo "Error: set BASIL_APPLE_TEAM_ID before notarizing." >&2
    exit 64
fi

if [[ -z "$APP_VERSION" ]]; then
    APP_VERSION="$(node -p "require('$DESKTOP_DIR/package.json').version")"
fi
BUILD_NUMBER="$(date '+%Y%m%d%H%M')"
STAMP="$(date '+%Y%m%d_%H%M%S')"
OUTPUT_DIR="$DESKTOP_DIR/release/signed/$STAMP"

# 1. Backend.
if [[ "$BACKEND_SOURCE" != "staged" ]]; then
    log "📦 Staging the backend from $BACKEND_SOURCE"
    "$REPO_ROOT/scripts/stage-desktop-backend.sh" --from "$BACKEND_SOURCE"
elif [[ ! -x "$DESKTOP_DIR/resources/backend/python/bin/python3" ]]; then
    echo "Error: --backend staged was given but desktop/resources/backend holds no backend." >&2
    exit 66
fi

# 2. Web assets, the TypeScript build, and the staged resources.
if [[ "$SKIP_ASSETS" != true ]]; then
    for asset_script in "$REPO_ROOT"/scripts/build-*-assets.sh; do
        log "🧱 $(basename "$asset_script")"
        bash "$asset_script"
    done
    if [[ ! -d "$DESKTOP_DIR/node_modules" ]]; then
        (cd "$DESKTOP_DIR" && npm ci)
    fi
    (cd "$DESKTOP_DIR" && npm run build)
    bash "$REPO_ROOT/scripts/stage-desktop-resources.sh"
fi

# Since Electron 42 `npm ci` no longer downloads the Electron binary, and `package:mac:local` packages the one in node_modules/electron/dist.
if [[ ! -d "$DESKTOP_DIR/node_modules/electron/dist" ]]; then
    (cd "$DESKTOP_DIR" && node node_modules/electron/install.js)
fi

# 3. Package without electron-builder signing; this script signs the whole bundle itself, in the order the notary service needs.
log "📦 Packaging Basil $APP_VERSION ($BUILD_NUMBER)"
rm -rf "$DESKTOP_DIR/release/local"
(cd "$DESKTOP_DIR" && npm run package:mac:local -- -c.extraMetadata.version="$APP_VERSION" -c.mac.bundleVersion="$BUILD_NUMBER")
PACKAGED_APP="$DESKTOP_DIR/release/local/mac-arm64/Basil.app"
if [[ ! -d "$PACKAGED_APP" ]]; then
    echo "Error: electron-builder did not produce $PACKAGED_APP" >&2
    exit 1
fi

mkdir -p "$OUTPUT_DIR"
APP_PATH="$OUTPUT_DIR/Basil.app"
ditto "$PACKAGED_APP" "$APP_PATH"
rm -rf "$DESKTOP_DIR/release/local"

# 4. Stamp the provenance the same way build_app.sh does. Info.plist is not part of the asar integrity hash, and nothing is signed yet.
INFO_PLIST="$APP_PATH/Contents/Info.plist"
plutil -replace CFBundleVersion -string "$BUILD_NUMBER" "$INFO_PLIST"
plutil -replace CFBundleShortVersionString -string "$APP_VERSION" "$INFO_PLIST"
if [[ -n "${BASIL_SOURCE_COMMIT:-}" ]]; then
    plutil -replace BasilSourceCommit -string "$BASIL_SOURCE_COMMIT" "$INFO_PLIST"
fi
if [[ -n "${BASIL_SOURCE_REPOSITORY:-}" ]]; then
    plutil -replace BasilSourceRepository -string "$BASIL_SOURCE_REPOSITORY" "$INFO_PLIST"
fi

# The Sparkle keys are inert in Electron. Copies of Basil installed from the Swift app read the update feed through their own Info.plist, so the feed only has to list this build with a higher CFBundleVersion for Sparkle to replace the bundle, and verify_release_artifact.sh requires the keys on every repository build. Like build_app.sh, set both the feed URL and the public key, or neither.
if [[ -n "${BASIL_SPARKLE_FEED_URL:-}" && -n "${BASIL_SPARKLE_PUBLIC_ED_KEY:-}" ]]; then
    plutil -replace SUFeedURL -string "$BASIL_SPARKLE_FEED_URL" "$INFO_PLIST"
    plutil -replace SUPublicEDKey -string "$BASIL_SPARKLE_PUBLIC_ED_KEY" "$INFO_PLIST"
    if [[ "${BASIL_SPARKLE_REQUIRE_SIGNED_FEED:-}" == "1" ]]; then
        plutil -replace SURequireSignedFeed -bool true "$INFO_PLIST"
        plutil -replace SUVerifyUpdateBeforeExtraction -bool true "$INFO_PLIST"
    fi
elif [[ -n "${BASIL_SPARKLE_FEED_URL:-}" || -n "${BASIL_SPARKLE_PUBLIC_ED_KEY:-}" ]]; then
    echo "Error: set both BASIL_SPARKLE_FEED_URL and BASIL_SPARKLE_PUBLIC_ED_KEY, or leave both unset." >&2
    exit 64
fi

# The Electron host updates itself with electron-updater, which reads Contents/Resources/app-update.yml (outside the asar, so editing it does not disturb the integrity hash). electron-builder writes a GitHub provider there from electron-builder.yml. A build gets the feed it was configured with, the folder that holds the Sparkle appcast, or none: an app with no update feed does not look for updates, the way a Swift build without SUFeedURL had no Sparkle controller.
UPDATE_CONFIG="$APP_PATH/Contents/Resources/app-update.yml"
if [[ -n "${BASIL_SPARKLE_FEED_URL:-}" ]]; then
    printf 'provider: generic\nurl: %s\nupdaterCacheDirName: basil-updater\n' "${BASIL_SPARKLE_FEED_URL%/*}" > "$UPDATE_CONFIG"
else
    rm -f "$UPDATE_CONFIG"
fi

# Basil's built-in Google client secret, from BASIL_GOOGLE_CLIENT_SECRET, goes into the packaged backend now because the signature below must cover it. Without the variable the build has no built-in Google app.
"$SCRIPT_DIR/inject_release_oauth_secrets.sh" "$APP_PATH"

# 5. Sign and verify.
"$SCRIPT_DIR/sign_electron_app.sh" "$APP_PATH" --entitlements "$DESKTOP_DIR/build/mac/entitlements.plist"
"$SCRIPT_DIR/verify_bundle_self_contained.sh" "$APP_PATH"

# The update archive for electron-updater (Squirrel.Mac): the signed app at the top level of a zip. It is made from the signed bundle, so its code directory hash equals the notarized DMG's app, which verify_update_zip.sh checks. "arm64" in the name is how electron-updater picks the file for Apple silicon.
ZIP_PATH="$OUTPUT_DIR/Basil-electron-$APP_VERSION-arm64-mac.zip"
ditto -c -k --sequesterRsrc --keepParent "$APP_PATH" "$ZIP_PATH"

# 6. Disk image: the app, an Applications link, and the uninstaller that verify_release_artifact.sh requires. The Swift DMG's window layout is not reproduced here.
DMG_PATH="$OUTPUT_DIR/Basil-electron-$APP_VERSION.dmg"
DMG_STAGING="$(mktemp -d)"
trap 'rm -rf "$DMG_STAGING"' EXIT
ditto "$APP_PATH" "$DMG_STAGING/Basil.app"
ln -s /Applications "$DMG_STAGING/Applications"
cp "$SCRIPT_DIR/uninstall_basil.sh" "$DMG_STAGING/Uninstall Basil.command"
chmod +x "$DMG_STAGING/Uninstall Basil.command"
hdiutil create -volname "Basil" -srcfolder "$DMG_STAGING" -fs HFS+ -format UDZO -ov "$DMG_PATH" >/dev/null
if [[ "$AD_HOC" != true ]]; then
    codesign --force --sign "$BASIL_DEVELOPER_ID_CERT" --timestamp "$DMG_PATH"
fi
hdiutil verify "$DMG_PATH" >/dev/null

# 7. Notarize the disk image, which covers every binary inside it, and staple the ticket.
if [[ "$NOTARIZE" == true ]]; then
    "$SCRIPT_DIR/notarize_app.sh" "$APP_PATH" --dmg "$DMG_PATH" --skip-app-notarize
fi

log "✅ Built $DMG_PATH"
echo "$OUTPUT_DIR"
