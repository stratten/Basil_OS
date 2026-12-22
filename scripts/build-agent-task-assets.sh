#!/bin/bash
# Build every canonical app WKWebView bundle and copy it to Swift resources.
#
# This is the CANONICAL builder for the app's embedded web bundles. It builds
# and stages every bundle under web-components/ that is registered by a
# "basilWebBundle" entry in its package.json and has no dedicated builder, into
# shared-assets/<assetsDir>/. The list is discovered, not written here: run
# `node scripts/web-bundles.mjs list` to see it.
#
# The Settings, Setup Assistant, profile editor, and Skill Reconciliation bundles
# are built by their own scripts and are not part of this list.
#
# Both dev.sh and build/scripts/build_electron_app.sh MUST
# invoke this script (rather than duplicating the build inline) so there is
# exactly one path that produces and stages the JS/CSS that gets bundled
# into the .app's Contents/Resources directory.
#
# Failure modes are loud and fatal on purpose: a stale staged bundle silently
# ships ancient UI into the .app, which is extremely hard to diagnose from
# the Swift side. We refuse to leave an empty staged dir on the way out.
#
# Usage: ./build-agent-task-assets.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="${SCRIPT_DIR}/.."

fail() {
    echo "❌ build-agent-task-assets.sh: $1" >&2
    exit 1
}

if ! type -P npm >/dev/null 2>&1; then
    fail "npm not found on PATH. Install Node.js (https://nodejs.org) before running this script."
fi

WEB_SYMBOL_ASSET_DIR="$PROJECT_ROOT/web-components/shared/assets/native-symbols"
REQUIRED_WEB_SYMBOL_ASSETS=(
    conversation-new.png
    conversation-sidebar.png
    conversation-sidebar-expand.png
    copy.png
    open-file.png
    show-in-folder.png
    open-preview-window.png
    open-local-web-preview.png
    analysis-action-items.png
    analysis-suggested-actions.png
    analysis-summary.png
    analysis-decisions.png
    analysis-questions.png
    analysis-sentiment.png
    analysis-custom.png
    agent-sidebar.png
    agent-close.png
    agent-collapse.png
    local-preview-refresh.png
    local-preview-send.png
    local-preview-play.png
    dill-icon.png
    assistant-close.png
    assistant-minimize.png
    assistant-collapse.png
    assistant-history.png
    assistant-mic.png
    assistant-keyboard.png
    assistant-mic-fill.png
    assistant-stop.png
    assistant-check.png
    assistant-edit.png
    assistant-cancel.png
    assistant-save.png
    assistant-refine.png
    assistant-pencil.png
    assistant-submit.png
    assistant-copy-rich.png
    assistant-copy-markdown.png
    assistant-copied.png
    assistant-sidebar.png
    assistant-search.png
    transcription-close.png
    transcription-close-fill.png
    transcription-expand.png
    transcription-minimize.png
    transcription-mic-fill.png
    transcription-record.png
    transcription-stop.png
    transcription-copy.png
    transcription-copied.png
    transcription-clear.png
    transcription-warning.png
    transcription-upload-doc.png
    transcription-upload-drop.png
    transcription-waveform.png
    guide-conversation.png
    guide-activity-capture.png
    guide-models.png
    guide-thinking-models.png
    guide-cloud-pricing.png
    guide-advanced-options.png
    guide-privacy.png
)
for symbol_asset in "${REQUIRED_WEB_SYMBOL_ASSETS[@]}"; do
    if [ ! -f "$WEB_SYMBOL_ASSET_DIR/$symbol_asset" ]; then
        fail "Static web symbol asset missing: $WEB_SYMBOL_ASSET_DIR/$symbol_asset. These PNGs are committed source assets exported from SF Symbols; restore the missing file(s) from version control or re-export from Xcode and commit the result."
    fi
done

# STEP 0: Regenerate processing-color defaults from the canonical Swift
# literals. This MUST run before the Vite build so the bundled JS picks up
# any change to AestheticSystem.Colors.defaultProcessing*. The generator
# overwrites backend/src/api/core/models/generated_processing_colors.py and
# both web-components/*/src/theme/generated-defaults.ts files;
# if they change it prints a WARNING to stderr so `git status` surfaces
# the drift and a developer can commit the regenerated files. If the
# generator can't parse the Swift source it exits non-zero, which under
# `set -euo pipefail` aborts the build immediately rather than silently
# shipping stale defaults.
echo ""
echo "🎨 STEP 0: Regenerating processing color defaults from Swift source..."
PYTHON_BIN=""
for candidate in python3 python; do
    if type -P "$candidate" >/dev/null 2>&1; then
        PYTHON_BIN="$candidate"
        break
    fi
done
if [ -z "$PYTHON_BIN" ]; then
    fail "python3 (or python) not found on PATH. Required to regenerate processing color defaults."
fi
if ! "$PYTHON_BIN" "$SCRIPT_DIR/generate_processing_color_defaults.py"; then
    fail "Processing-color generator failed. Refusing to build with stale defaults."
fi

# Every bundle this script owns is discovered from web-components/ (a package.json "basilWebBundle" entry; see scripts/web-bundles.mjs) and built and staged by scripts/build-web-bundle.sh, so a new bundle needs no edit here. Bundles with a dedicated builder (Setup Assistant, profile editor, Settings, Skill Reconciliation) are skipped.
BUNDLE_LIST="$(node "$SCRIPT_DIR/web-bundles.mjs" list --generic)" || fail "Could not discover the web bundles. See the message above, or run: node scripts/web-bundles.mjs list"
if [ -z "$BUNDLE_LIST" ]; then
    fail "Bundle discovery found no web bundles under web-components/."
fi
while IFS=$'\t' read -r bundle_component _; do
    bash "$SCRIPT_DIR/build-web-bundle.sh" "$bundle_component" || fail "Building $bundle_component failed."
done <<< "$BUNDLE_LIST"

echo ""
echo "✅ All WKWebView bundles built and staged successfully."
