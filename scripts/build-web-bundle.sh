#!/bin/bash
# Build one embedded web bundle with Vite and stage it under shared-assets/.
#
# Usage: scripts/build-web-bundle.sh <Component>
#   <Component> is a folder name under web-components/ that is registered as a bundle by a "basilWebBundle" entry in its package.json (see scripts/web-bundles.mjs). Its staging folder and the entry pages the build must produce are discovered from that registration and the package's vite config, not listed here.
#
# This is the one place that turns a bundle's Vite output into its staged folder. scripts/build-agent-task-assets.sh calls it for every bundle it owns, and scripts/watch-web-bundles.mjs calls it for the bundle that changed.
#
# Failure modes are loud and fatal on purpose: a stale staged bundle silently ships ancient UI, and an empty staged folder is worse. The staged folder is only replaced after the build has produced every expected entry page and at least one JavaScript file, so a failed build leaves the previous good bundle in place.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="${SCRIPT_DIR}/.."

fail() {
    echo "❌ build-web-bundle.sh: $1" >&2
    exit 1
}

if [ $# -ne 1 ]; then
    fail "usage: scripts/build-web-bundle.sh <Component>"
fi
COMPONENT="$1"

if ! type -P npm >/dev/null 2>&1 || ! type -P node >/dev/null 2>&1; then
    fail "node and npm are required on PATH. Install Node.js (https://nodejs.org) before running this script."
fi

# Read the whole list before filtering it: an early exit from the filter would close the pipe on the discovery script, which pipefail then reports as a failure.
BUNDLE_LIST="$(node "$SCRIPT_DIR/web-bundles.mjs" list 2>/dev/null || true)"
BUNDLE_LINE="$(printf '%s\n' "$BUNDLE_LIST" | awk -F'\t' -v component="$COMPONENT" '$1 == component { print; exit }')"
if [ -z "$BUNDLE_LINE" ]; then
    fail "$COMPONENT is not a registered web bundle. Add a \"basilWebBundle\" entry to web-components/$COMPONENT/package.json, or check the name against: node scripts/web-bundles.mjs list"
fi
STAGED_NAME="$(printf '%s' "$BUNDLE_LINE" | cut -f2)"
IFS=',' read -r -a EXPECTED_HTML_PATHS <<< "$(printf '%s' "$BUNDLE_LINE" | cut -f3)"

WEB_DIR="$PROJECT_ROOT/web-components/$COMPONENT"
RESOURCES_DIR="$PROJECT_ROOT/shared-assets/$STAGED_NAME"

echo ""
echo "🔧 Building web bundle..."
echo "   Source:      $WEB_DIR"
echo "   Staging dir: $RESOURCES_DIR"

pushd "$WEB_DIR" >/dev/null

if [ ! -d "node_modules" ]; then
    echo "📦 Installing npm dependencies (no node_modules present in $WEB_DIR)..."
    npm install
fi

echo "🏗️  Running Vite build in $WEB_DIR..."
if ! npm run build; then
    popd >/dev/null
    fail "Vite build failed in $WEB_DIR. The staged bundle at $RESOURCES_DIR has NOT been updated; do not ship."
fi

DIST_DIR="$WEB_DIR/dist"

if [ ! -d "$DIST_DIR" ]; then
    popd >/dev/null
    fail "Vite reported success but $DIST_DIR was not produced."
fi
for html_rel_path in "${EXPECTED_HTML_PATHS[@]}"; do
    if [ ! -f "$DIST_DIR/$html_rel_path" ]; then
        popd >/dev/null
        fail "Expected entry HTML missing after build: $DIST_DIR/$html_rel_path"
    fi
done
DIST_JS_COUNT=$(find "$DIST_DIR/assets" -maxdepth 1 -type f -name '*.js' 2>/dev/null | wc -l | tr -d ' ')
if [ "$DIST_JS_COUNT" = "0" ]; then
    popd >/dev/null
    fail "No JS bundle found in $DIST_DIR/assets after build. Refusing to stage an empty bundle."
fi

echo "📂 Staging built assets to $RESOURCES_DIR..."
rm -rf "$RESOURCES_DIR"
mkdir -p "$RESOURCES_DIR"
cp -R "$DIST_DIR/"* "$RESOURCES_DIR/"

for html_rel_path in "${EXPECTED_HTML_PATHS[@]}"; do
    if [ ! -f "$RESOURCES_DIR/$html_rel_path" ]; then
        popd >/dev/null
        fail "Stage step did not produce $RESOURCES_DIR/$html_rel_path. Resources directory is in an inconsistent state."
    fi
done
STAGED_JS_COUNT=$(find "$RESOURCES_DIR/assets" -maxdepth 1 -type f -name '*.js' 2>/dev/null | wc -l | tr -d ' ')
if [ "$STAGED_JS_COUNT" = "0" ]; then
    popd >/dev/null
    fail "Stage step produced no JS in $RESOURCES_DIR/assets. Refusing to leave a broken staged bundle."
fi

echo "✅ Built and staged successfully:"
ls -la "$RESOURCES_DIR/assets/" | sed 's/^/   /'

popd >/dev/null
