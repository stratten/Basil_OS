#!/bin/bash
# Signs an Electron-packaged Basil.app from the inside out, then verifies the result.
#
# Usage: sign_electron_app.sh <app_path> --entitlements <plist>
#
# BASIL_DEVELOPER_ID_CERT names the signing identity, exactly as the archived Swift build_app.sh read it. Use "-" for an ad-hoc signature when testing the bundle structure; an ad-hoc bundle cannot be notarized.
#
# Order, which Apple's notary service and Gatekeeper both depend on:
#   1. Every Mach-O file, including the Python runtime, the backend's compiled libraries, the native helper, and Electron's helper executables, through deep_sign_app.sh. It signs framework bundles last.
#   2. Each Electron helper app bundle under Contents/Frameworks, so the bundle's own seal covers its Info.plist.
#   3. The main executable, then the app bundle.
# The same entitlements file is used throughout, which is what electron-builder's inherit file does for the helpers.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

APP_PATH=""
ENTITLEMENTS=""
while [[ $# -gt 0 ]]; do
    case "$1" in
        --entitlements) ENTITLEMENTS="${2:-}"; shift 2 ;;
        -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
        *)
            if [[ -n "$APP_PATH" ]]; then
                echo "Error: unexpected argument $1" >&2
                exit 64
            fi
            APP_PATH="$1"
            shift
            ;;
    esac
done

if [[ -z "$APP_PATH" || -z "$ENTITLEMENTS" ]]; then
    echo "Usage: $0 <app_path> --entitlements <plist>" >&2
    exit 64
fi
if [[ ! -d "$APP_PATH" ]]; then
    echo "Error: app not found at $APP_PATH" >&2
    exit 66
fi
if [[ ! -f "$ENTITLEMENTS" ]]; then
    echo "Error: entitlements file not found at $ENTITLEMENTS" >&2
    exit 66
fi
if [[ -z "${BASIL_DEVELOPER_ID_CERT:-}" ]]; then
    echo "Error: set BASIL_DEVELOPER_ID_CERT to a signing identity, or \"-\" for an ad-hoc test signature." >&2
    exit 64
fi

IDENTITY="$BASIL_DEVELOPER_ID_CERT"
SIGN_OPTIONS=()
if [[ "$IDENTITY" != "-" ]]; then
    SIGN_OPTIONS=(--timestamp --options runtime)
fi

MAIN_EXECUTABLE_NAME="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP_PATH/Contents/Info.plist")"
MAIN_EXECUTABLE="$APP_PATH/Contents/MacOS/$MAIN_EXECUTABLE_NAME"
if [[ ! -f "$MAIN_EXECUTABLE" ]]; then
    echo "Error: the bundle's main executable is missing at $MAIN_EXECUTABLE" >&2
    exit 66
fi

sign_one() {
    codesign --force --sign "$IDENTITY" "${SIGN_OPTIONS[@]+"${SIGN_OPTIONS[@]}"}" --entitlements "$ENTITLEMENTS" "$1"
}

echo "🔏 Signing every Mach-O file and framework…"
"$SCRIPT_DIR/deep_sign_app.sh" "$APP_PATH" --entitlements "$ENTITLEMENTS"

echo "🔏 Signing Electron helper app bundles…"
helper_count=0
while IFS= read -r -d '' helper; do
    sign_one "$helper"
    helper_count=$((helper_count + 1))
done < <(find "$APP_PATH/Contents/Frameworks" -maxdepth 1 -type d -name '*.app' -print0 2>/dev/null)
echo "   Signed $helper_count helper bundle(s)."

echo "🔏 Signing the main executable and the app bundle…"
sign_one "$MAIN_EXECUTABLE"
sign_one "$APP_PATH"

echo "🔍 Verifying the signature…"
codesign --verify --deep --strict "$APP_PATH"
if [[ "$IDENTITY" == "-" ]]; then
    "$SCRIPT_DIR/verify_signed_macho.sh" "$APP_PATH"
else
    "$SCRIPT_DIR/verify_signed_macho.sh" "$APP_PATH" --release
fi
echo "✅ Signed $APP_PATH"
