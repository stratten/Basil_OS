#!/usr/bin/env bash
# Usage: inject_release_oauth_secrets.sh <path to Basil.app>
#
# Writes Basil's Google client secret into the packaged backend so an official build can offer "Sign in with Google" with nothing to type. The secret never enters version control: it comes from BASIL_GOOGLE_CLIENT_SECRET, which the release owner keeps in local/release.env and the release-build GitHub environment keeps as a secret. Run it after packaging and before signing, because the signature must cover the file.
#
# When BASIL_GOOGLE_CLIENT_SECRET is unset, as in a community or ad-hoc build, nothing is written and that build has no built-in Google app: people use "Use my own Google app" instead. Dropbox needs nothing here because its app key is public and lives in backend/src/api/services/substrate/transport/oauth_clients.py.

set -euo pipefail

if [[ $# -ne 1 || ! -d "$1" ]]; then
    echo "Usage: inject_release_oauth_secrets.sh <path to Basil.app>" >&2
    exit 64
fi

readonly TRANSPORT_DIR="$1/Contents/Resources/backend/src/api/services/substrate/transport"
readonly TARGET="$TRANSPORT_DIR/_release_oauth_secrets.py"

if [[ -z "${BASIL_GOOGLE_CLIENT_SECRET:-}" ]]; then
    rm -f "$TARGET"
    echo "ℹ️  BASIL_GOOGLE_CLIENT_SECRET is not set: this build has no built-in Google app."
    exit 0
fi

if [[ ! -d "$TRANSPORT_DIR" ]]; then
    echo "Error: the packaged backend has no $TRANSPORT_DIR; the bundle layout changed." >&2
    exit 66
fi

# A Google client secret is URL-safe characters only. Refusing anything else keeps the generated Python file from ever needing quoting.
if [[ ! "$BASIL_GOOGLE_CLIENT_SECRET" =~ ^[A-Za-z0-9_-]{8,128}$ ]]; then
    echo "Error: BASIL_GOOGLE_CLIENT_SECRET does not look like a Google client secret (letters, digits, '-' and '_' only)." >&2
    exit 65
fi

printf '# Written by build/scripts/inject_release_oauth_secrets.sh at packaging time. It is not in the repository.\nGOOGLE_CLIENT_SECRET = "%s"\n' "$BASIL_GOOGLE_CLIENT_SECRET" > "$TARGET"
chmod 644 "$TARGET"
echo "✅ Wrote the built-in Google client secret into the packaged backend."
