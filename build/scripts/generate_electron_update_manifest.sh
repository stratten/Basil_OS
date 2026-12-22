#!/usr/bin/env bash
set -euo pipefail

# Writes latest-mac.yml, the update manifest electron-updater reads for the macOS Electron host.
#
# Usage: generate_electron_update_manifest.sh --version X.Y.Z --zip <Basil-...-arm64-mac.zip> --download-url <https URL the zip is published at> --output <latest-mac.yml>
#
# The manifest lists the zip by absolute URL, so it can live in the update-feed release while the zip lives in the numbered stable release. The updater checks the downloaded zip against the SHA-512 recorded here, then Squirrel.Mac checks that the new app is signed by the same team as the running one.

fail() {
    echo "Error: $1" >&2
    exit 64
}

VERSION=""
ZIP_PATH=""
DOWNLOAD_URL=""
OUTPUT_PATH=""
while [[ $# -gt 0 ]]; do
    case "$1" in
        --version) VERSION="${2:-}"; shift 2 ;;
        --zip) ZIP_PATH="${2:-}"; shift 2 ;;
        --download-url) DOWNLOAD_URL="${2:-}"; shift 2 ;;
        --output) OUTPUT_PATH="${2:-}"; shift 2 ;;
        -h|--help) sed -n '4,8p' "$0"; exit 0 ;;
        *) fail "unknown argument $1" ;;
    esac
done

[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "--version must look like X.Y.Z."
[[ -f "$ZIP_PATH" ]] || fail "--zip must name an existing file."
[[ "$DOWNLOAD_URL" == https://* ]] || fail "--download-url must be an https URL."
[[ "$DOWNLOAD_URL" == *arm64* ]] || fail "the download URL must contain \"arm64\" so electron-updater selects it on Apple silicon."
[[ -n "$OUTPUT_PATH" ]] || fail "--output is required."

sha512="$(openssl dgst -sha512 -binary "$ZIP_PATH" | openssl base64 -A)"
size="$(wc -c < "$ZIP_PATH" | tr -d '[:space:]')"
release_date="$(date -u '+%Y-%m-%dT%H:%M:%S.000Z')"

cat > "$OUTPUT_PATH" <<MANIFEST
version: $VERSION
files:
  - url: $DOWNLOAD_URL
    sha512: $sha512
    size: $size
path: $DOWNLOAD_URL
sha512: $sha512
releaseDate: '$release_date'
MANIFEST

echo "Wrote $OUTPUT_PATH for $VERSION ($size bytes, $(basename "$DOWNLOAD_URL"))."
