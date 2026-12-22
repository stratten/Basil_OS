#!/usr/bin/env bash
set -euo pipefail

# The release owner's one-command website release of the Electron-hosted Basil. It loads local/release.env (signing identity, notarization profile, feed address, bucket), builds the backend bundle, builds and signs the app with build_electron_app.sh, then writes the website feeds and optionally publishes them with publish_electron_website_release.sh.
#
# Usage: release.sh --version X.Y.Z [--notarize] [--upload]
#
# --notarize  Submit the DMG to Apple's notary service and staple the ticket.
# --upload    Publish the zip, DMGs, latest-mac.yml, and appcast.xml with s3cmd. Without it the feeds are written under build/ and nothing is published.

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
readonly RELEASE_ENV_FILE="$REPO_ROOT/local/release.env"

if [[ -f "$RELEASE_ENV_FILE" ]]; then
    set -a
    source "$RELEASE_ENV_FILE"
    set +a
fi

VERSION=""
NOTARIZE=false
UPLOAD=false
while [[ $# -gt 0 ]]; do
    case "$1" in
        --version) VERSION="${2:-}"; shift 2 ;;
        --notarize) NOTARIZE=true; shift ;;
        --upload) UPLOAD=true; shift ;;
        -h|--help) sed -n '4,9p' "$0"; exit 0 ;;
        *) echo "Error: unknown argument $1" >&2; exit 64 ;;
    esac
done
if [[ -z "$VERSION" ]]; then
    echo "Error: --version X.Y.Z is required." >&2
    exit 64
fi
if [[ "$UPLOAD" == true && "$NOTARIZE" != true ]]; then
    echo "Error: --upload publishes a public release and requires --notarize." >&2
    exit 64
fi

"$REPO_ROOT/scripts/stage-desktop-backend.sh" --build

build_args=(--backend staged --version "$VERSION")
if [[ "$NOTARIZE" == true ]]; then
    build_args+=(--notarize)
fi
build_log="$(mktemp)"
trap 'rm -f "$build_log"' EXIT
"$REPO_ROOT/build/scripts/build_electron_app.sh" "${build_args[@]}" | tee "$build_log"
output_dir="$(tail -n 1 "$build_log")"

publish_args=(--output-dir "$output_dir" --version "$VERSION")
if [[ "$UPLOAD" == true ]]; then
    publish_args+=(--upload)
fi
"$REPO_ROOT/build/scripts/publish_electron_website_release.sh" "${publish_args[@]}"
