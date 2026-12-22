#!/usr/bin/env bash
# Run from the repository root: ./dev.sh [--no-clean] [--no-watch-web] [--llama-verbose] [--remote-debugging[=PORT]]
#
# Builds web assets, compiles desktop/ (Electron), stages desktop/resources/ + the OS-native helper (BasilMacHelper on macOS, basil-linux-helper on Linux), starts the Poetry backend, and launches Electron against it. The Swift host is archived and is no longer built here.
# --no-watch-web  Turns off the web bundle watcher. By default dev.sh also runs scripts/watch-web-bundles.mjs, which rebuilds an embedded web bundle (web-components/<Component>) whenever its source, or a shared file it imports, changes, and stages the result where the running host serves it from. It never restarts the backend or the host: close and reopen a window to load its new build. Its output goes to "zz. Logs/web-watch.log". Changes to the host (desktop/src) and to the backend still need a restart.
# --remote-debugging[=PORT]  Launches Electron with Chromium's --remote-debugging-port (default 9222, bound to 127.0.0.1) so Chrome can attach DevTools to any Basil window through chrome://inspect, for example to record a Performance trace. Any local process can attach while it is on, so leave it off for normal work. Chromium's own spelling, --remote-debugging-port=PORT, is accepted as an alias. Example: ./dev.sh --no-clean --remote-debugging
# --llama-verbose  Turns on llama.cpp's own diagnostic output in the backend log (zz. Logs/uvicorn.log), including how much of each prompt was reused from the prefix cache and how much was re-read. Use it to find out why a local-model call spent a long time "reading the prompt". It makes the log much noisier, so leave it off for normal work. It sets BASIL_LLAMA_CPP_VERBOSE=1 for the backend this script starts, including any crash-restart, and it does not persist: the next ./dev.sh run is quiet again. Example: ./dev.sh --no-clean --llama-verbose
set -euo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
readonly CLIENT_DIR="$REPO_ROOT/client"
readonly DESKTOP_DIR="$REPO_ROOT/desktop"
readonly HOST_OS="$(uname -s)"
cd "$CLIENT_DIR"

# Global variables
HOST_KIND="electron"
BACKEND_STARTED=false
BACKEND_DIR="$REPO_ROOT/backend"
FFMPEG_LGPL_PREFIX="${BASIL_FFMPEG_PREFIX:-$REPO_ROOT/build/third_party/ffmpeg-lgpl}"
FFMPEG_LGPL_BUILDER="$REPO_ROOT/build/scripts/build_ffmpeg_lgpl.sh"
SKIP_CLEAN=false # New variable to control cleaning
PRESERVE_BACKEND_ON_EXIT=false
CLIENT_CRASH_RESTART_LIMIT=3
CLIENT_CRASH_RESTART_DELAYS=(1 2 4)
INTERRUPTED=false
APP_PID=""
DESKTOP_TAIL_PID=""
WATCH_WEB=true
WEB_WATCH_PID=""
WEB_WATCH_TAIL_PID=""
REMOTE_DEBUGGING_PORT=""

# Parse instruction line arguments
while [ $# -gt 0 ]; do
    case "$1" in
        --host)
            if [ $# -lt 2 ]; then
                echo "❌ Error: --host requires a value ('electron')."
                exit 1
            fi
            HOST_KIND="$2"
            shift 2
            ;;
        --host=*)
            HOST_KIND="${1#--host=}"
            shift
            ;;
        --no-clean)
            SKIP_CLEAN=true
            shift
            ;;
        --no-watch-web)
            WATCH_WEB=false
            shift
            ;;
        --llama-verbose)
            export BASIL_LLAMA_CPP_VERBOSE=1 # Read by llama_cpp_load_plan.py; inherited by every backend spawn below
            shift
            ;;
        --remote-debugging)
            REMOTE_DEBUGGING_PORT="9222"
            shift
            ;;
        --remote-debugging=*)
            REMOTE_DEBUGGING_PORT="${1#--remote-debugging=}"
            shift
            ;;
        --remote-debugging-port)
            if [ $# -lt 2 ]; then
                echo "❌ Error: --remote-debugging-port requires a port number."
                exit 1
            fi
            REMOTE_DEBUGGING_PORT="$2"
            shift 2
            ;;
        --remote-debugging-port=*)
            REMOTE_DEBUGGING_PORT="${1#--remote-debugging-port=}"
            shift
            ;;
        -h|--help)
            echo "Usage: ./dev.sh [--no-clean] [--no-watch-web] [--llama-verbose] [--remote-debugging[=PORT]]"
            exit 0
            ;;
        *)
            echo "❌ Error: Unknown argument '$1'."
            echo "Usage: ./dev.sh [--no-clean] [--no-watch-web] [--llama-verbose] [--remote-debugging[=PORT]]"
            exit 1
            ;;
    esac
done

if [ "$HOST_KIND" = "swift" ]; then
    echo "❌ Error: The Swift host is archived and ./dev.sh no longer builds it. Run ./dev.sh with no --host option for the Electron host."
    exit 1
fi
if [ "$HOST_KIND" != "electron" ]; then
    echo "❌ Error: Unsupported --host value '$HOST_KIND'. The only host is 'electron'."
    exit 1
fi
if [ -n "$REMOTE_DEBUGGING_PORT" ]; then
    if ! [[ "$REMOTE_DEBUGGING_PORT" =~ ^[0-9]+$ ]] || [ "$REMOTE_DEBUGGING_PORT" -lt 1024 ] || [ "$REMOTE_DEBUGGING_PORT" -gt 65535 ]; then
        echo "❌ Error: --remote-debugging port must be a number from 1024 to 65535 (got '$REMOTE_DEBUGGING_PORT')."
        exit 1
    fi
fi

echo "🚀 Building Basil (Electron host on $HOST_OS)..."

# Diagnostics helper: prefixes lines with a UTC timestamp + dev.sh's PID +
# its parent PID. The 'fork: Resource temporarily unavailable' symptom
# observed in the production logs is consistent with the OS process
# table being saturated by dev/parent process churn, so every backend
# spawn / cleanup decision below is annotated with this header so a log
# reviewer can correlate spawn events to the originating shell instance.
dev_log() {
    local label="$1"
    shift
    local ts
    ts=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
    echo "[dev.sh][$ts][pid=$$ ppid=$PPID][$label] $*"
}

# Find Python executable
PYTHON_CMD=""
if type -P python3 &> /dev/null; then
    PYTHON_CMD="python3"
elif type -P python &> /dev/null; then
    PYTHON_CMD="python"
else
    echo "❌ Error: Python not found. Please install Python 3."
    exit 1
fi

echo "🐍 Using Python: $($PYTHON_CMD --version)"

if [ ! -x "$FFMPEG_LGPL_PREFIX/bin/ffmpeg" ]; then
    echo "🎬 Building the verified LGPL FFmpeg dependency..."
    if ! bash "$FFMPEG_LGPL_BUILDER" "$FFMPEG_LGPL_PREFIX"; then
        echo "❌ Error: Could not build LGPL FFmpeg."
        exit 1
    fi
fi
if ! "$FFMPEG_LGPL_PREFIX/bin/ffmpeg" -version 2>&1 | grep --quiet -- '--disable-gpl'; then
    echo "❌ Error: FFmpeg at $FFMPEG_LGPL_PREFIX is not configured with --disable-gpl."
    exit 1
fi
if "$FFMPEG_LGPL_PREFIX/bin/ffmpeg" -version 2>&1 | grep --quiet -- '--enable-gpl'; then
    echo "❌ Error: FFmpeg at $FFMPEG_LGPL_PREFIX is GPL-enabled."
    exit 1
fi
echo "✅ Using LGPL FFmpeg: $FFMPEG_LGPL_PREFIX/bin/ffmpeg"

# Clean up any existing backend processes and state files
echo "🧹 Cleaning up any existing backend processes..."
pkill -f "uvicorn.*api.main:app" || true
pkill -f "python.*api.main" || true
pkill -f "python -m api.main" || true
lsof -i :8000 | grep LISTEN | awk '{print $2}' | xargs kill -9 2>/dev/null || true
rm -f ../.backend.pid ../.server_port

# Kill any dev client instances left over from a previous dev.sh run.
# launch_client() below always starts a fresh process without checking for one
# already running, so without this every re-run accumulates another stale
# instance (each holding its own now-outdated compiled code) instead of
# replacing it. These patterns match only this repository's dev outputs, never
# a packaged /Applications build.
echo "🧹 Cleaning up any existing dev Basil app instances..."
# macOS runs the host from a Basil.app copy of the stock Electron.app (see build_electron_host); it lives under node_modules so it is ignored by git.
DEV_HOST_APP="$DESKTOP_DIR/node_modules/.cache/basil-dev-host/Basil.app"
pkill -f "$DESKTOP_DIR/node_modules/electron/dist/.*$DESKTOP_DIR" 2>/dev/null || true
pkill -f "$DESKTOP_DIR/node_modules/.cache/basil-dev-host/.*$DESKTOP_DIR" 2>/dev/null || true
pkill -f "$DESKTOP_DIR/resources/native-helper/" 2>/dev/null || true

# Huey task DB / PID cleanup intentionally omitted: Huey was removed in Phase 1
# of the Huey-removal plan. Background work (model downloads, capture cleanup)
# now lives inside the FastAPI process; there is no separate consumer to kill.

# Function to cleanup processes
cleanup() {
    echo "🧹 Cleaning up processes..."

    # Stop following the backend log, if it is being followed (it is not yet when this runs at start-up).
    if [ -n "${LOG_TAIL_PID:-}" ]; then
        kill "$LOG_TAIL_PID" 2>/dev/null || true
        LOG_TAIL_PID=""
    fi

    # Kill backend if running
    if [ -f ../.backend.pid ]; then
        local pid=$(cat ../.backend.pid)
        if ps -p $pid > /dev/null 2>&1; then
            echo "🛑 Stopping backend process (PID: $pid)..."
            kill -TERM $pid 2>/dev/null || kill -KILL $pid 2>/dev/null || true
        fi
        rm -f ../.backend.pid
    fi

    # More aggressive cleanup of any remaining processes
    echo "🧹 Performing thorough process cleanup..."

    # Kill any Python processes related to our app
    pkill -f "uvicorn.*api.main:app" 2>/dev/null || true
    pkill -f "python.*api.main" 2>/dev/null || true
    pkill -f "python -m api.main" 2>/dev/null || true

    # Kill any processes using our ports
    if type -P lsof &> /dev/null; then
        for port in $(seq 8000 8010); do
            echo "🔍 Checking port $port..."
            lsof -i :$port | grep LISTEN | awk '{print $2}' | xargs kill -9 2>/dev/null || true
        done
    fi

    # Force kill any Python processes that might be related to our app
    ps aux | grep -E "python.*(api.main|uvicorn)" | grep -v grep | awk '{print $2}' | xargs kill -9 2>/dev/null || true

    # Remove state files
    rm -f ../.server_port
    rm -f ../.backend.pid

    echo "✨ Cleanup complete"
}

# Register cleanup handler
trap cleanup EXIT INT TERM

# Initial cleanup
cleanup

# Start Python backend
echo "🐍 Starting Python backend..."

# Check for Poetry environment
if [ ! -f "$REPO_ROOT/poetry.lock" ]; then
    echo "❌ Error: Poetry lock file not found at $REPO_ROOT/poetry.lock"
    echo "Please ensure the Python backend is properly set up with Poetry"
    exit 1
fi

cd "$BACKEND_DIR"

# Ensure Poetry is installed
if ! type -P poetry &> /dev/null; then
    echo "📦 Installing Poetry..."
    curl -sSL https://install.python-poetry.org | python3 -
fi

# Install dependencies if needed
echo "📦 Checking Python dependencies..."
poetry install

# (Huey consumer launch removed in Phase 1 of the Huey-removal plan.
# Model downloads + capture cleanup now run inside the same uvicorn process.)

# Function to check if a port is available (matching start_backend.sh)
check_port() {
    local port_to_check=$1
    if nc -z localhost $port_to_check 2>/dev/null; then
        return 1 # Port is in use
    else
        return 0 # Port is available
    fi
}

# Find available port (exactly like start_backend.sh)
START_PORT=8000
MAX_PORT_ATTEMPTS=10
FOUND_PORT=""

echo "🔍 Searching for an available port starting from $START_PORT..."
for i in $(seq 0 $MAX_PORT_ATTEMPTS); do
    CURRENT_PORT=$((START_PORT + i))
    if check_port $CURRENT_PORT; then
        PORT=$CURRENT_PORT
        FOUND_PORT="true"
        echo "✅ Port $PORT is available."
        break
    else
        echo "⚠️ Port $CURRENT_PORT is in use."
    fi
done

if [ -z "$FOUND_PORT" ]; then
    echo "❌ Error: Could not find an available port in the range $START_PORT-$((START_PORT + MAX_PORT_ATTEMPTS))."
    exit 1
fi

# Logging setup for uvicorn
LOG_DIR="../zz. Logs"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/uvicorn.log"

# Start the server using Poetry with uvicorn module (matching start_backend.sh approach)
echo "🚀 Starting backend with Poetry on port $PORT (logging to $LOG_FILE)"

# Set up a clean PATH that matches the packaged environment (no Homebrew paths)
# But include Poetry's location for development
POETRY_PATH=""
if type -P poetry &> /dev/null; then
    POETRY_PATH=$(dirname "$(which poetry)")
    echo "📦 Found Poetry at: $POETRY_PATH"
fi

# The backend is started, stopped and restarted by scripts/dev-backend.sh, the same script the development build of the Mac app runs when its backend monitor restarts a backend that has stopped answering, so a restart in development behaves like the restart a full build does. The script sends the backend's output to the log file only, so it is shown here by following that log.
DEV_BACKEND_SCRIPT="$REPO_ROOT/scripts/dev-backend.sh"
touch "$LOG_FILE"
tail -n 0 -F "$LOG_FILE" &
LOG_TAIL_PID=$!

dev_log backend "Spawning initial uvicorn (port=$PORT, reason=initial_start)"
if ! "$DEV_BACKEND_SCRIPT" start "$PORT"; then
    echo "❌ Error: scripts/dev-backend.sh could not start the backend"
    exit 1
fi
INITIAL_BACKEND_PID="$(cat ../.backend.pid)"
dev_log backend "Recorded initial backend PID=$INITIAL_BACKEND_PID"

# Write the port to a file for anything that reads it
echo $PORT > ../.server_port

cd - > /dev/null

# Generate DEV VARIANT icons before staging the desktop host
echo "🎨 Generating DEV VARIANT icons with circular runtime Dock icon support..."
# Run through Poetry, like the backend, so the script gets the dependencies pyproject.toml declares (Pillow) instead of whatever the first python3 on PATH happens to have installed.
if ! (cd "$REPO_ROOT" && poetry run python scripts/generate_icons.py --variant=dev); then
    echo "❌ Error: Failed to generate DEV VARIANT icons. Please check scripts/generate_icons.py"
    exit 1
fi
echo "✅ DEV VARIANT icons generated."

# Build agent-task web components.
#
# This is the ONLY supported path for refreshing the staged WKWebView bundle
# at shared-assets/AgentTaskWebAssets/. If this step is
# skipped or silently fails, desktop staging will copy a stale bundle into
# desktop/resources/ and the running host will load ancient UI with no
# indication anything is wrong (we have been bitten by this).
#
# Therefore: a missing OR failing canonical build script is FATAL here.
echo "🌐 Building agent-task web components..."
AGENT_TASK_BUILD_SCRIPT="$REPO_ROOT/scripts/build-agent-task-assets.sh"
if [ ! -f "$AGENT_TASK_BUILD_SCRIPT" ]; then
    echo "❌ ERROR: Canonical asset builder not found at $AGENT_TASK_BUILD_SCRIPT"
    echo "   Refusing to launch with a potentially stale staged WKWebView bundle."
    exit 1
fi
if ! bash "$AGENT_TASK_BUILD_SCRIPT"; then
    echo "❌ ERROR: Agent-task web components build failed."
    echo "   The staged bundle at shared-assets/AgentTaskWebAssets"
    echo "   may be stale or inconsistent. Aborting before the desktop host stages a bad bundle."
    exit 1
fi
STAGED_WEB_ASSETS_DIR="../shared-assets/AgentTaskWebAssets/assets"
if [ ! -d "$STAGED_WEB_ASSETS_DIR" ] || [ -z "$(ls -A "$STAGED_WEB_ASSETS_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_WEB_ASSETS_DIR is empty/missing."
    exit 1
fi
STAGED_TRANSIENT_POPOVER_ENTRY="../shared-assets/AgentTaskWebAssets/src/entries/transient-popover.html"
if [ ! -f "$STAGED_TRANSIENT_POPOVER_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_TRANSIENT_POPOVER_ENTRY is missing."
    exit 1
fi
STAGED_MINI_PANEL_DIR="../shared-assets/ScheduledRunMiniPanelAssets/assets"
if [ ! -d "$STAGED_MINI_PANEL_DIR" ] || [ -z "$(ls -A "$STAGED_MINI_PANEL_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_MINI_PANEL_DIR is empty/missing."
    exit 1
fi
STAGED_MODEL_DOWNLOAD_PANEL_DIR="../shared-assets/ModelDownloadMiniPanelAssets/assets"
if [ ! -d "$STAGED_MODEL_DOWNLOAD_PANEL_DIR" ] || [ -z "$(ls -A "$STAGED_MODEL_DOWNLOAD_PANEL_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_MODEL_DOWNLOAD_PANEL_DIR is empty/missing."
    exit 1
fi
STAGED_MODEL_DOWNLOAD_PANEL_ENTRY="../shared-assets/ModelDownloadMiniPanelAssets/src/entries/model-download-mini-panel.html"
if [ ! -f "$STAGED_MODEL_DOWNLOAD_PANEL_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_MODEL_DOWNLOAD_PANEL_ENTRY is missing."
    exit 1
fi
STAGED_POWER_USER_GUIDE_PANEL_DIR="../shared-assets/PowerUserGuidePanelAssets/assets"
if [ ! -d "$STAGED_POWER_USER_GUIDE_PANEL_DIR" ] || [ -z "$(ls -A "$STAGED_POWER_USER_GUIDE_PANEL_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_POWER_USER_GUIDE_PANEL_DIR is empty/missing."
    exit 1
fi
STAGED_POWER_USER_GUIDE_PANEL_ENTRY="../shared-assets/PowerUserGuidePanelAssets/src/entries/power-user-guide-panel.html"
if [ ! -f "$STAGED_POWER_USER_GUIDE_PANEL_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_POWER_USER_GUIDE_PANEL_ENTRY is missing."
    exit 1
fi
STAGED_VOICE_MODE_PANEL_DIR="../shared-assets/VoiceModePanelAssets/assets"
if [ ! -d "$STAGED_VOICE_MODE_PANEL_DIR" ] || [ -z "$(ls -A "$STAGED_VOICE_MODE_PANEL_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_VOICE_MODE_PANEL_DIR is empty/missing."
    exit 1
fi
STAGED_VOICE_MODE_PANEL_ENTRY="../shared-assets/VoiceModePanelAssets/src/entries/voice-mode-panel.html"
if [ ! -f "$STAGED_VOICE_MODE_PANEL_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_VOICE_MODE_PANEL_ENTRY is missing."
    exit 1
fi
STAGED_SETUP_ASSISTANT_RESUME_TOAST_DIR="../shared-assets/SetupAssistantResumeToastAssets/assets"
if [ ! -d "$STAGED_SETUP_ASSISTANT_RESUME_TOAST_DIR" ] || [ -z "$(ls -A "$STAGED_SETUP_ASSISTANT_RESUME_TOAST_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_SETUP_ASSISTANT_RESUME_TOAST_DIR is empty/missing."
    exit 1
fi
STAGED_SETUP_ASSISTANT_RESUME_TOAST_ENTRY="../shared-assets/SetupAssistantResumeToastAssets/src/entries/setup-assistant-resume-toast.html"
if [ ! -f "$STAGED_SETUP_ASSISTANT_RESUME_TOAST_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_SETUP_ASSISTANT_RESUME_TOAST_ENTRY is missing."
    exit 1
fi
STAGED_STARTUP_LOADING_WINDOW_DIR="../shared-assets/StartupLoadingWindowAssets/assets"
if [ ! -d "$STAGED_STARTUP_LOADING_WINDOW_DIR" ] || [ -z "$(ls -A "$STAGED_STARTUP_LOADING_WINDOW_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_STARTUP_LOADING_WINDOW_DIR is empty/missing."
    exit 1
fi
STAGED_STARTUP_LOADING_WINDOW_ENTRY="../shared-assets/StartupLoadingWindowAssets/src/entries/startup-loading.html"
if [ ! -f "$STAGED_STARTUP_LOADING_WINDOW_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_STARTUP_LOADING_WINDOW_ENTRY is missing."
    exit 1
fi
STAGED_MEETING_PANEL_DIR="../shared-assets/MeetingDetectedMiniPanelAssets/assets"
if [ ! -d "$STAGED_MEETING_PANEL_DIR" ] || [ -z "$(ls -A "$STAGED_MEETING_PANEL_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_MEETING_PANEL_DIR is empty/missing."
    exit 1
fi
STAGED_MEETING_ASSISTANT_DIR="../shared-assets/MeetingAssistantWebAssets/assets"
if [ ! -d "$STAGED_MEETING_ASSISTANT_DIR" ] || [ -z "$(ls -A "$STAGED_MEETING_ASSISTANT_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_MEETING_ASSISTANT_DIR is empty/missing."
    exit 1
fi
STAGED_MEETING_ASSISTANT_ENTRY="../shared-assets/MeetingAssistantWebAssets/src/entries/meeting-assistant.html"
if [ ! -f "$STAGED_MEETING_ASSISTANT_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_MEETING_ASSISTANT_ENTRY is missing."
    exit 1
fi
STAGED_MEETING_ANALYSIS_ENTRY="../shared-assets/MeetingAssistantWebAssets/src/entries/meeting-analysis.html"
if [ ! -f "$STAGED_MEETING_ANALYSIS_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_MEETING_ANALYSIS_ENTRY is missing."
    exit 1
fi
STAGED_MEETING_COMPANION_ENTRY="../shared-assets/MeetingAssistantWebAssets/src/entries/meeting-companion.html"
if [ ! -f "$STAGED_MEETING_COMPANION_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_MEETING_COMPANION_ENTRY is missing."
    exit 1
fi
STAGED_ASSISTANT_SESSION_DIR="../shared-assets/AssistantSessionWebAssets/assets"
if [ ! -d "$STAGED_ASSISTANT_SESSION_DIR" ] || [ -z "$(ls -A "$STAGED_ASSISTANT_SESSION_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_ASSISTANT_SESSION_DIR is empty/missing."
    exit 1
fi
STAGED_ASSISTANT_SESSION_ENTRY="../shared-assets/AssistantSessionWebAssets/src/entries/assistant-session.html"
if [ ! -f "$STAGED_ASSISTANT_SESSION_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_ASSISTANT_SESSION_ENTRY is missing."
    exit 1
fi
STAGED_ASSISTANT_HISTORY_ENTRY="../shared-assets/AssistantSessionWebAssets/src/entries/assistant-output-history.html"
if [ ! -f "$STAGED_ASSISTANT_HISTORY_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_ASSISTANT_HISTORY_ENTRY is missing."
    exit 1
fi
STAGED_TRANSCRIPTION_WIDGET_DIR="../shared-assets/TranscriptionWidgetWebAssets/assets"
if [ ! -d "$STAGED_TRANSCRIPTION_WIDGET_DIR" ] || [ -z "$(ls -A "$STAGED_TRANSCRIPTION_WIDGET_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_TRANSCRIPTION_WIDGET_DIR is empty/missing."
    exit 1
fi
STAGED_TRANSCRIPTION_WIDGET_ENTRY="../shared-assets/TranscriptionWidgetWebAssets/src/entries/transcription-widget.html"
if [ ! -f "$STAGED_TRANSCRIPTION_WIDGET_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_TRANSCRIPTION_WIDGET_ENTRY is missing."
    exit 1
fi
STAGED_AUDIO_UPLOAD_ENTRY="../shared-assets/TranscriptionWidgetWebAssets/src/entries/audio-file-upload.html"
if [ ! -f "$STAGED_AUDIO_UPLOAD_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_AUDIO_UPLOAD_ENTRY is missing."
    exit 1
fi
STAGED_AGENT_TASK_CAPTURE_DIR="../shared-assets/AgentTaskCaptureInputWebAssets/assets"
if [ ! -d "$STAGED_AGENT_TASK_CAPTURE_DIR" ] || [ -z "$(ls -A "$STAGED_AGENT_TASK_CAPTURE_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_AGENT_TASK_CAPTURE_DIR is empty/missing."
    exit 1
fi
STAGED_AGENT_TASK_CAPTURE_ENTRY="../shared-assets/AgentTaskCaptureInputWebAssets/src/entries/agent-task-capture-input.html"
if [ ! -f "$STAGED_AGENT_TASK_CAPTURE_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_AGENT_TASK_CAPTURE_ENTRY is missing."
    exit 1
fi
STAGED_AMBIENT_PANEL_DIR="../shared-assets/AmbientSuggestionsPanelAssets/assets"
if [ ! -d "$STAGED_AMBIENT_PANEL_DIR" ] || [ -z "$(ls -A "$STAGED_AMBIENT_PANEL_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_AMBIENT_PANEL_DIR is empty/missing."
    exit 1
fi
STAGED_BASIL_BOARD_DIR="../shared-assets/BasilBoardWebAssets/assets"
if [ ! -d "$STAGED_BASIL_BOARD_DIR" ] || [ -z "$(ls -A "$STAGED_BASIL_BOARD_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_BASIL_BOARD_DIR is empty/missing."
    exit 1
fi
STAGED_BASIL_BOARD_ENTRY="../shared-assets/BasilBoardWebAssets/src/entries/basil-board.html"
if [ ! -f "$STAGED_BASIL_BOARD_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_BASIL_BOARD_ENTRY is missing."
    exit 1
fi
STAGED_CONVERSATION_ENTRY="../shared-assets/BasilBoardWebAssets/src/entries/conversation.html"
if [ ! -f "$STAGED_CONVERSATION_ENTRY" ]; then
    echo "❌ ERROR: Asset build reported success but $STAGED_CONVERSATION_ENTRY is missing."
    exit 1
fi

echo "📦 Staged WKWebView bundles ready:"
ls -la "$STAGED_WEB_ASSETS_DIR"
ls -la "$STAGED_MINI_PANEL_DIR"
ls -la "$STAGED_MODEL_DOWNLOAD_PANEL_DIR"
ls -la "$STAGED_MEETING_PANEL_DIR"
ls -la "$STAGED_AMBIENT_PANEL_DIR"
ls -la "$STAGED_BASIL_BOARD_DIR"
ls -la "$STAGED_MEETING_ASSISTANT_DIR"

# Build setup assistant web components.
#
# Same canonical-build requirement as the other WKWebView bundles: the staged
# resources are what stage-desktop-resources.sh copies into the development host, so the dev flow
# must fail loudly if the setup assistant bundle cannot be refreshed.
echo "🌐 Building setup assistant web components..."
SETUP_ASSISTANT_BUILD_SCRIPT="$REPO_ROOT/scripts/build-setup-assistant-assets.sh"
if [ ! -f "$SETUP_ASSISTANT_BUILD_SCRIPT" ]; then
    echo "❌ ERROR: Canonical setup assistant asset builder not found at $SETUP_ASSISTANT_BUILD_SCRIPT"
    echo "   Refusing to launch with a potentially stale SetupAssistantWebAssets bundle."
    exit 1
fi
if ! bash "$SETUP_ASSISTANT_BUILD_SCRIPT"; then
    echo "❌ ERROR: Setup assistant web components build failed."
    echo "   The staged bundle at shared-assets/SetupAssistantWebAssets"
    echo "   may be stale or inconsistent. Aborting before the desktop host stages a bad bundle."
    exit 1
fi
STAGED_SETUP_ASSISTANT_DIR="../shared-assets/SetupAssistantWebAssets"
if [ ! -d "$STAGED_SETUP_ASSISTANT_DIR" ] || [ -z "$(ls -A "$STAGED_SETUP_ASSISTANT_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Setup assistant asset build reported success but $STAGED_SETUP_ASSISTANT_DIR is empty/missing."
    exit 1
fi
echo "📦 Staged setup assistant WKWebView bundle ready:"
ls -la "$STAGED_SETUP_ASSISTANT_DIR"

# Build profile editor web components.
#
# Same canonical-build requirement as the other WKWebView bundles: the staged
# resources at shared-assets/ProfileMemorySkillsEditorWebAssets/
# are what stage-desktop-resources.sh copies into the development host and what the Profile Editor
# webview (launched from the Memory and Skills settings subtabs) loads at
# runtime. If we skip this step, edits to web-components/
# ProfileMemorySkillsEditor/ never reach the running dev build and the editor
# silently runs the previous bundle.
echo "🌐 Building profile editor web components..."
PROFILE_EDITOR_BUILD_SCRIPT="$REPO_ROOT/scripts/build-profile-editor-assets.sh"
if [ ! -f "$PROFILE_EDITOR_BUILD_SCRIPT" ]; then
    echo "❌ ERROR: Canonical profile editor asset builder not found at $PROFILE_EDITOR_BUILD_SCRIPT"
    echo "   Refusing to launch with a potentially stale ProfileMemorySkillsEditorWebAssets bundle."
    exit 1
fi
if ! bash "$PROFILE_EDITOR_BUILD_SCRIPT"; then
    echo "❌ ERROR: Profile editor web components build failed."
    echo "   The staged bundle at shared-assets/ProfileMemorySkillsEditorWebAssets"
    echo "   may be stale or inconsistent. Aborting before the desktop host stages a bad bundle."
    exit 1
fi
STAGED_PROFILE_EDITOR_DIR="../shared-assets/ProfileMemorySkillsEditorWebAssets"
if [ ! -d "$STAGED_PROFILE_EDITOR_DIR" ] || [ -z "$(ls -A "$STAGED_PROFILE_EDITOR_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Profile editor asset build reported success but $STAGED_PROFILE_EDITOR_DIR is empty/missing."
    exit 1
fi
echo "📦 Staged profile editor WKWebView bundle ready:"
ls -la "$STAGED_PROFILE_EDITOR_DIR"

# Build settings appearance web components.
#
# Same canonical-build requirement as the other WKWebView bundles: the staged
# resources at shared-assets/SettingsWebAssets/ are what
# stage-desktop-resources.sh copies into the development host and what the "Settings - React" window
# (opened from its own top-level menu bar item) loads at runtime. If we skip
# this step, edits to web-components/SettingsWebComponents/ never
# reach the running dev build and the window silently runs the previous
# bundle.
echo "🌐 Building settings appearance web components..."
SETTINGS_APPEARANCE_BUILD_SCRIPT="$REPO_ROOT/scripts/build-settings-appearance-assets.sh"
if [ ! -f "$SETTINGS_APPEARANCE_BUILD_SCRIPT" ]; then
    echo "❌ ERROR: Canonical settings appearance asset builder not found at $SETTINGS_APPEARANCE_BUILD_SCRIPT"
    echo "   Refusing to launch with a potentially stale SettingsWebAssets bundle."
    exit 1
fi
if ! bash "$SETTINGS_APPEARANCE_BUILD_SCRIPT"; then
    echo "❌ ERROR: Settings appearance web components build failed."
    echo "   The staged bundle at shared-assets/SettingsWebAssets"
    echo "   may be stale or inconsistent. Aborting before the desktop host stages a bad bundle."
    exit 1
fi
STAGED_SETTINGS_APPEARANCE_DIR="../shared-assets/SettingsWebAssets"
if [ ! -d "$STAGED_SETTINGS_APPEARANCE_DIR" ] || [ -z "$(ls -A "$STAGED_SETTINGS_APPEARANCE_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Settings appearance asset build reported success but $STAGED_SETTINGS_APPEARANCE_DIR is empty/missing."
    exit 1
fi
echo "📦 Staged settings appearance WKWebView bundle ready:"
ls -la "$STAGED_SETTINGS_APPEARANCE_DIR"

# Build skill reconciliation workspace web components.
#
# Same canonical-build requirement as the other WKWebView bundles: the staged
# resources at shared-assets/SkillReconciliationWorkspaceWebAssets/
# are what stage-desktop-resources.sh copies into the development host and what the Skill
# Reconciliation Workspace webview (launched from the Skills settings subtab)
# loads at runtime. If we skip this step, edits to web-components/
# SkillReconciliationWorkspace/ never reach the running dev build and the
# workspace silently runs the previous bundle.
echo "🌐 Building skill reconciliation workspace web components..."
RECONCILIATION_BUILD_SCRIPT="$REPO_ROOT/scripts/build-skill-reconciliation-workspace-assets.sh"
if [ ! -f "$RECONCILIATION_BUILD_SCRIPT" ]; then
    echo "❌ ERROR: Canonical skill reconciliation asset builder not found at $RECONCILIATION_BUILD_SCRIPT"
    echo "   Refusing to launch with a potentially stale SkillReconciliationWorkspaceWebAssets bundle."
    exit 1
fi
if ! bash "$RECONCILIATION_BUILD_SCRIPT"; then
    echo "❌ ERROR: Skill reconciliation workspace web components build failed."
    echo "   The staged bundle at shared-assets/SkillReconciliationWorkspaceWebAssets"
    echo "   may be stale or inconsistent. Aborting before the desktop host stages a bad bundle."
    exit 1
fi
STAGED_RECONCILIATION_DIR="../shared-assets/SkillReconciliationWorkspaceWebAssets"
if [ ! -d "$STAGED_RECONCILIATION_DIR" ] || [ -z "$(ls -A "$STAGED_RECONCILIATION_DIR" 2>/dev/null)" ]; then
    echo "❌ ERROR: Skill reconciliation asset build reported success but $STAGED_RECONCILIATION_DIR is empty/missing."
    exit 1
fi
echo "📦 Staged skill reconciliation WKWebView bundle ready:"
ls -la "$STAGED_RECONCILIATION_DIR"

build_electron_host() {
    echo "⚡ Building Electron desktop host and staging native helper..."

    if ! type -P npm &> /dev/null || ! type -P node &> /dev/null; then
        echo "❌ ERROR: Node.js and npm are required to build the Electron desktop host."
        exit 1
    fi

    if [ ! -d "$DESKTOP_DIR/node_modules" ]; then
        echo "📦 Installing desktop/ npm dependencies..."
        if ! (cd "$DESKTOP_DIR" && npm install); then
            echo "❌ ERROR: npm install failed in $DESKTOP_DIR."
            exit 1
        fi
    fi

    if [ ! -d "$DESKTOP_DIR/node_modules/electron/dist" ]; then
        echo "📦 Downloading native Electron binary..."
        if ! (cd "$DESKTOP_DIR" && ELECTRON_SKIP_BINARY_DOWNLOAD= node node_modules/electron/install.js); then
            echo "❌ ERROR: Failed to download the Electron native binary."
            exit 1
        fi
    fi

    # The Dock labels a running app from its bundle, and the stock Electron.app (a folder called Electron.app that shares the identifier com.github.Electron with every other Electron-based app) is labeled "Electron" however its Info.plist is edited; macOS itself reports the plist's name while the Dock tile still says Electron. So development runs from a Basil.app copy with its own identifier. The copy is an APFS clone, so it costs no disk space, and it is rebuilt only when the Electron version changes. Packaged builds take "Basil" from electron-builder.yml.
    local stock_electron_app="$DESKTOP_DIR/node_modules/electron/dist/Electron.app"
    if [ "$HOST_OS" = "Darwin" ] && [ -d "$stock_electron_app" ]; then
        local dev_host_dir
        dev_host_dir="$(dirname "$DEV_HOST_APP")"
        local stock_version
        stock_version="$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" "$stock_electron_app/Contents/Info.plist" 2>/dev/null || true)"
        if [ ! -d "$DEV_HOST_APP" ] || [ "$(cat "$dev_host_dir/electron-version" 2>/dev/null || true)" != "$stock_version-icon-$(shasum "$DESKTOP_DIR/build/icon.icns" | cut -d' ' -f1)" ]; then
            echo "🪪 Building the Basil.app development host from Electron $stock_version..."
            rm -rf "$dev_host_dir"
            mkdir -p "$dev_host_dir"
            cp -Rc "$stock_electron_app" "$DEV_HOST_APP" 2>/dev/null || cp -R "$stock_electron_app" "$DEV_HOST_APP"
            local dev_host_plist="$DEV_HOST_APP/Contents/Info.plist"
            for key_value in "CFBundleName Basil" "CFBundleDisplayName Basil" "CFBundleIdentifier com.stratten.basil.dev"; do
                /usr/libexec/PlistBuddy -c "Set :${key_value%% *} ${key_value#* }" "$dev_host_plist" >/dev/null 2>&1 \
                    || /usr/libexec/PlistBuddy -c "Add :${key_value%% *} string ${key_value#* }" "$dev_host_plist"
            done
            # The Dock and the app switcher show the bundle's own icon until the host sets one at run time.
            cp "$DESKTOP_DIR/build/icon.icns" "$DEV_HOST_APP/Contents/Resources/electron.icns"
            codesign --force --deep -s - "$DEV_HOST_APP" >/dev/null 2>&1 || echo "⚠️ Could not re-sign the development host; macOS may refuse to launch it."
            /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$DEV_HOST_APP" >/dev/null 2>&1 || true
            echo "$stock_version-icon-$(shasum "$DESKTOP_DIR/build/icon.icns" | cut -d' ' -f1)" > "$dev_host_dir/electron-version"
        fi
    fi

    if [ "$SKIP_CLEAN" = false ]; then
        echo "🧹 Cleaning previous desktop/dist and desktop/resources outputs..."
        rm -rf "$DESKTOP_DIR/dist" "$DESKTOP_DIR/resources"
    else
        echo "⏩ Skipping desktop/ clean as per --no-clean flag."
    fi

    echo "🏗️ Compiling desktop/ TypeScript..."
    if ! (cd "$DESKTOP_DIR" && npm run build); then
        echo "❌ ERROR: desktop/ TypeScript build failed."
        exit 1
    fi

    if [ ! -f "$DESKTOP_DIR/dist/main/index.js" ]; then
        echo "❌ ERROR: Expected Electron entry point missing at $DESKTOP_DIR/dist/main/index.js."
        exit 1
    fi

    echo "📦 Staging web assets, tray icons, and OS-native helper..."
    if ! bash "$REPO_ROOT/scripts/stage-desktop-resources.sh"; then
        echo "❌ ERROR: scripts/stage-desktop-resources.sh failed."
        exit 1
    fi

    if [ "$HOST_OS" = "Darwin" ]; then
        if [ ! -x "$DESKTOP_DIR/resources/native-helper/BasilMacHelper" ]; then
            echo "❌ ERROR: Expected staged BasilMacHelper binary missing at $DESKTOP_DIR/resources/native-helper/BasilMacHelper."
            exit 1
        fi
    elif [ "$HOST_OS" = "Linux" ]; then
        if [ ! -x "$DESKTOP_DIR/resources/native-helper/basil-linux-helper" ]; then
            echo "❌ ERROR: Expected staged basil-linux-helper binary missing at $DESKTOP_DIR/resources/native-helper/basil-linux-helper."
            exit 1
        fi
    fi

    echo "✅ Electron host and native helper built and staged."
}

build_electron_host

file_mtime() {
    local target="$1"
    if [ "$HOST_OS" = "Darwin" ]; then
        /usr/bin/stat -f %m "$target" 2>/dev/null || echo ""
    else
        stat -c %Y "$target" 2>/dev/null || echo ""
    fi
}

# Test backend connection
echo "🔌 Testing backend connection..."
# A backend that is still making progress is never failed by a clock. A cold start on a large database can take minutes, and killing it only throws the finished work away so the next launch repeats it. The backend reports the step it is in and a heartbeat (see scripts/backend_startup_verdict.sh), and this loop fails it only when the process is gone, reports a failure, stops updating, or sits in one step past a very high limit.
BACKEND_POLL_INTERVAL_SECONDS=2
BACKEND_PROGRESS_FILE="${BASIL_STARTUP_PROGRESS_FILE:-$HOME/.basil/runtime/startup_progress.txt}"
BACKEND_WAIT_STARTED="$(date +%s)"
# The pid file was written when the backend was launched, so its age tells the verdict which progress records belong to this launch.
BACKEND_LAUNCHED_AFTER="$(file_mtime ../.backend.pid)"
BACKEND_FAILURE_REASON=""
# shellcheck source=scripts/backend_startup_verdict.sh
source "$REPO_ROOT/scripts/backend_startup_verdict.sh"
RETRY_COUNT=0
# Hard cap on how many times we will spawn a replacement backend during
# the readiness wait. The previous loop would try to (re)spawn on every
# missing-PID iteration, which combined with slow uvicorn startup +
# `pkill -f` could fork a replacement on every poll until the process
# table was exhausted (the `fork: Resource temporarily unavailable`
# pattern observed in the logs). One replacement is enough to recover
# from a genuinely dead process; anything beyond that is masking a real
# failure.
MAX_REPLACEMENT_SPAWNS=1
REPLACEMENT_SPAWNS=0

spawn_replacement_backend() {
    local reason="$1"
    if [ "$REPLACEMENT_SPAWNS" -ge "$MAX_REPLACEMENT_SPAWNS" ]; then
        dev_log backend "Refusing to spawn another backend (already=$REPLACEMENT_SPAWNS, max=$MAX_REPLACEMENT_SPAWNS, reason=$reason)"
        return 1
    fi
    REPLACEMENT_SPAWNS=$((REPLACEMENT_SPAWNS + 1))
    dev_log backend "Spawning replacement uvicorn #$REPLACEMENT_SPAWNS (port=$PORT, reason=$reason)"
    if ! "$DEV_BACKEND_SCRIPT" start "$PORT"; then
        dev_log backend "scripts/dev-backend.sh could not start a replacement backend (reason=$reason)"
        return 1
    fi
    local new_pid
    new_pid="$(cat "$REPO_ROOT/.backend.pid")"
    dev_log backend "Recorded replacement backend PID=$new_pid (reason=$reason)"
    return 0
}

backend_launch_was_replaced() {
    # A replacement backend is a new launch, so the wait and the progress records start over.
    BACKEND_WAIT_STARTED="$(date +%s)"
    BACKEND_LAUNCHED_AFTER="$(file_mtime ../.backend.pid)"
}

while ! curl -s "http://localhost:$PORT/health" > /dev/null; do
    RECORDED_PID=""
    if [ -f ../.backend.pid ]; then
        RECORDED_PID=$(cat ../.backend.pid)
    fi

    if [ -n "$RECORDED_PID" ] && kill -0 "$RECORDED_PID" 2>/dev/null; then
        # The recorded process is alive but /health is not ready yet. Health polling alone is NOT a reason to fail or replace it: the backend cannot answer until every startup step is done. Ask the progress it reports instead.
        backend_startup_verdict "$RECORDED_PID" "$BACKEND_PROGRESS_FILE" "$BACKEND_WAIT_STARTED" "$BACKEND_LAUNCHED_AFTER"
        dev_log backend "Recorded PID=$RECORDED_PID alive but /health not ready yet (attempt=$((RETRY_COUNT + 1)), verdict=$STARTUP_VERDICT, status=$STARTUP_STATUS)"
        if [ "$STARTUP_VERDICT" = "failed" ]; then
            BACKEND_FAILURE_REASON="$STARTUP_REASON"
            break
        fi
        # Every tenth second is enough to show the step without filling the terminal.
        if [ $((RETRY_COUNT % 5)) -eq 0 ]; then
            echo "⏳ Backend starting: $STARTUP_STATUS"
        fi
    elif [ -n "$RECORDED_PID" ]; then
        dev_log backend "Recorded PID=$RECORDED_PID confirmed dead - attempting replacement"
        rm -f ../.backend.pid
        if spawn_replacement_backend "recorded_pid_dead"; then
            backend_launch_was_replaced
        else
            BACKEND_FAILURE_REASON="the backend process (pid $RECORDED_PID) exited during startup, and a replacement could not be started"
            break
        fi
    else
        dev_log backend "Backend PID file missing - attempting replacement"
        # Only kill stragglers if we're about to spawn a replacement, to
        # avoid racing against a healthy process that just hasn't written
        # its PID yet.
        if pkill -f "uvicorn.*api.main:app" 2>/dev/null; then
            dev_log backend "Killed orphaned uvicorn before spawn"
        fi
        if spawn_replacement_backend "pid_file_missing"; then
            backend_launch_was_replaced
        else
            BACKEND_FAILURE_REASON="no backend process is running, and a replacement could not be started"
            break
        fi
    fi
    sleep $BACKEND_POLL_INTERVAL_SECONDS
    RETRY_COUNT=$((RETRY_COUNT + 1))
done

if [ -n "$BACKEND_FAILURE_REASON" ]; then
    print_backend_startup_failure "$BACKEND_FAILURE_REASON" "$LOG_FILE"
    if [ -f ../.backend.pid ]; then
        kill $(cat ../.backend.pid) 2>/dev/null || true
        rm -f ../.backend.pid
    fi
    rm -f ../.server_port
    exit 1
fi

echo "✅ Backend is responding"
BACKEND_STARTED=true

launch_client() {
    APP_PID=""

    echo "🚀 Launching Basil (Electron host)..."
    # The host does not start this backend, but it watches it and, like a full build, restarts it when it stops answering. The restart runs scripts/dev-backend.sh.
    export BASIL_DEV_BACKEND_SCRIPT="$DEV_BACKEND_SCRIPT"
    # Ctrl+C stops the backend but leaves the host running, and the host must not then restart a backend that nothing tracks. It restarts one only while this process is alive.
    export BASIL_DEV_SUPERVISOR_PID="$$"

    local electron_bin=""
    if [ "$HOST_OS" = "Darwin" ] && [ -x "$DEV_HOST_APP/Contents/MacOS/Electron" ]; then
        electron_bin="$DEV_HOST_APP/Contents/MacOS/Electron"
    elif [ "$HOST_OS" = "Darwin" ] && [ -x "$DESKTOP_DIR/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" ]; then
        electron_bin="$DESKTOP_DIR/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
    elif [ -x "$DESKTOP_DIR/node_modules/electron/dist/electron" ]; then
        electron_bin="$DESKTOP_DIR/node_modules/electron/dist/electron"
    elif [ -x "$DESKTOP_DIR/node_modules/.bin/electron" ]; then
        electron_bin="$DESKTOP_DIR/node_modules/.bin/electron"
    else
        echo "❌ Error: Electron binary not found under $DESKTOP_DIR/node_modules/electron/dist."
        return 1
    fi

    local electron_args=()
    if [ -n "$REMOTE_DEBUGGING_PORT" ]; then
        electron_args+=("--remote-debugging-port=$REMOTE_DEBUGGING_PORT")
        echo "🔎 Chromium remote debugging on 127.0.0.1:$REMOTE_DEBUGGING_PORT — open chrome://inspect in Chrome to attach DevTools."
    fi

    # The host's output goes only to a log file, never to this terminal, the way scripts/dev-backend.sh sends the backend's. A process writing to a terminal is held up whenever the terminal is slow to draw: Node writes to a terminal synchronously, so a stalled terminal froze the host's whole event loop (a Node process writing to a pseudo-terminal that stopped draining stood still for exactly as long as the terminal did, where one writing to a pipe or a file did not), and the old Swift client's saved main-thread stall samples show it stopped in write() to stdout. Chromium's GPU and renderer helpers inherit this stream too, and write their errors to it, so a terminal that is behind holds them up as well. Each launch, including a crash restart, writes "zz. Logs/desktop/desktop_<launch date>_<launch time>.log"; "zz. Logs/desktop.log" is a link to the newest, and the terminal shows it with `tail -F`, so only the tail waits for the terminal. Because the file keeps the host's whole output, it also keeps what the host prints while it shuts down after Ctrl+C.
    local desktop_log_dir="$REPO_ROOT/zz. Logs/desktop"
    local desktop_log="$desktop_log_dir/desktop_$(date +%Y%m%d_%H%M%S).log"
    mkdir -p "$desktop_log_dir"
    : > "$desktop_log"
    ln -sfn "desktop/$(basename "$desktop_log")" "$REPO_ROOT/zz. Logs/desktop.log"
    # A replacement launch after a crash follows the new file, not the old one.
    if [ -n "${DESKTOP_TAIL_PID:-}" ]; then
        kill "$DESKTOP_TAIL_PID" 2>/dev/null || true
    fi
    tail -n 0 -F "$desktop_log" &
    DESKTOP_TAIL_PID=$!
    echo "📝 Desktop host output is saved to $desktop_log and shown below"

    echo "⚡ Launching Electron desktop host directly against http://127.0.0.1:$PORT..."
    BASIL_HOST="127.0.0.1" \
    BASIL_PORT="$PORT" \
    BASIL_SKIP_BACKEND_SPAWN=1 \
        "$electron_bin" ${electron_args[@]+"${electron_args[@]}"} "$DESKTOP_DIR" >> "$desktop_log" 2>&1 &
    APP_PID=$!
    dev_log lifecycle "Launched Electron PID=$APP_PID port=$PORT"
    echo "🚀 Electron host launched with PID: $APP_PID"
    return 0
}

launch_client

# Rebuilds an embedded web bundle when its source changes and stages it for the running host, so a front-end tweak can be checked without restarting the backend or the host. Output goes to a log file, like the host's, and the terminal shows it with tail.
start_web_watch() {
    if [ "$WATCH_WEB" != true ]; then
        echo "⏭️  Web bundle watcher is off (--no-watch-web)."
        return 0
    fi
    if ! type -P node &> /dev/null; then
        echo "⚠️  Node.js not found; the web bundle watcher is not running."
        return 0
    fi
    local watch_log_dir="$REPO_ROOT/zz. Logs"
    local watch_log="$watch_log_dir/web-watch.log"
    mkdir -p "$watch_log_dir"
    : > "$watch_log"
    (cd "$REPO_ROOT" && exec node scripts/watch-web-bundles.mjs --parent-pid "$$") >> "$watch_log" 2>&1 &
    WEB_WATCH_PID=$!
    tail -n 0 -F "$watch_log" &
    WEB_WATCH_TAIL_PID=$!
    dev_log lifecycle "Started web bundle watcher PID=$WEB_WATCH_PID (log: $watch_log)"
    echo "👀 Watching web-components/ for changes; rebuilt bundles load the next time a window opens. Turn off with --no-watch-web."
}
start_web_watch

echo "✅ Build process completed!"

# Cleanup function (re-defined here to override the earlier one with a
# version that knows about $BACKEND_STARTED). Huey consumer cleanup is
# intentionally absent post Huey-removal.
cleanup() {
    dev_log cleanup "Performing thorough cleanup (BACKEND_STARTED=$BACKEND_STARTED)"

    # Stop following the backend log. The backend itself is not a child of this script, so the kill below targets it by pid and by name.
    if [ -n "${LOG_TAIL_PID:-}" ]; then
        kill "$LOG_TAIL_PID" 2>/dev/null || true
        LOG_TAIL_PID=""
    fi
    if [ -n "${WEB_WATCH_PID:-}" ]; then
        kill "$WEB_WATCH_PID" 2>/dev/null || true
        WEB_WATCH_PID=""
    fi
    if [ -n "${WEB_WATCH_TAIL_PID:-}" ]; then
        kill "$WEB_WATCH_TAIL_PID" 2>/dev/null || true
        WEB_WATCH_TAIL_PID=""
    fi

    if [ "$PRESERVE_BACKEND_ON_EXIT" = true ]; then
        dev_log cleanup "Preserving backend after exhausted desktop host crash restart budget"
        echo "⚠️ Basil (Electron) restart budget exhausted; backend remains running on port $PORT."
        echo "   Re-run ./dev.sh after investigating the host crash."
        return
    fi

    if [ -n "${APP_PID:-}" ] && kill -0 "$APP_PID" 2>/dev/null; then
        dev_log cleanup "Stopping desktop host PID=$APP_PID"
        kill -TERM "$APP_PID" 2>/dev/null || true
    fi
    pkill -f "$DESKTOP_DIR/resources/native-helper/" 2>/dev/null || true

    if [ "$BACKEND_STARTED" = true ] || [ -f ../.backend.pid ]; then
        if [ -f ../.backend.pid ]; then
            CLEANUP_PID=$(cat ../.backend.pid)
            if kill -0 "$CLEANUP_PID" 2>/dev/null; then
                dev_log cleanup "Killing recorded backend PID=$CLEANUP_PID"
                kill -9 "$CLEANUP_PID" 2>/dev/null || true
            else
                dev_log cleanup "Recorded backend PID=$CLEANUP_PID already dead"
            fi
            rm -f ../.backend.pid
        fi
        pkill -f "uvicorn.*api.main:app" 2>/dev/null && dev_log cleanup "Killed stray uvicorn matchers" || true
        pkill -f "python.*api.main" 2>/dev/null || true
        pkill -f "python -m api.main" 2>/dev/null || true
        rm -f ../.server_port
    fi

    # Kill any processes using our ports
    if type -P lsof &> /dev/null; then
        for port in $(seq 8000 8010); do
            echo "🔍 Checking port $port..."
            lsof -i :$port | grep LISTEN | awk '{print $2}' | xargs kill -9 2>/dev/null || true
        done
    fi

    # Force kill any Python processes that might be related to our app
    ps aux | grep -E "python.*(api.main|uvicorn)" | grep -v grep | awk '{print $2}' | xargs kill -9 2>/dev/null || true

    # Stop following the host's log last, so the lines the host writes while it shuts down still reach this terminal.
    if [ -n "${DESKTOP_TAIL_PID:-}" ]; then
        kill "$DESKTOP_TAIL_PID" 2>/dev/null || true
        DESKTOP_TAIL_PID=""
    fi

    echo "✨ Cleanup complete"
}

# Set up cleanup on script exit
trap cleanup EXIT
trap 'INTERRUPTED=true' INT

# Keep the script running to maintain the backend process. Two cases:
#
#   1. The direct launch above captured the desktop host PID into
#      $APP_PID. Wait on that PID so this script exits the moment the
#      user quits the app (menu-bar Quit, Cmd+Q, app crash, etc.). The
#      EXIT trap then fires `cleanup`, which kills the recorded backend
#      PID and any stray uvicorn workers - the same teardown Ctrl+C has
#      always produced. `wait` is signal-interruptible, so Ctrl+C still
#      works exactly as before.
#
#   2. The host exited before it could be tracked, so there is no PID to
#      wait on. Fall back to a sleep loop that only Ctrl+C ends.
if [ "$BACKEND_STARTED" = true ]; then
    if [ -n "${APP_PID:-}" ] && kill -0 "$APP_PID" 2>/dev/null; then
        CLIENT_CRASH_RESTART_COUNT=0
        echo "✨ Development environment ready! Quit the app or press Ctrl+C to stop the backend."

        while true; do
            dev_log lifecycle "Waiting on desktop host PID=$APP_PID restart_count=$CLIENT_CRASH_RESTART_COUNT"
            set +e
            wait "$APP_PID"
            APP_EXIT_STATUS=$?
            set -e

            if [ "$INTERRUPTED" = true ]; then
                dev_log lifecycle "Received SIGINT while waiting on desktop host PID=$APP_PID; running normal cleanup"
                break
            fi

            if [ "$APP_EXIT_STATUS" -eq 0 ]; then
                dev_log lifecycle "desktop host PID=$APP_PID exited normally; running cleanup via EXIT trap"
                break
            fi

            CLIENT_CRASH_RESTART_COUNT=$((CLIENT_CRASH_RESTART_COUNT + 1))
            if [ "$CLIENT_CRASH_RESTART_COUNT" -gt "$CLIENT_CRASH_RESTART_LIMIT" ]; then
                PRESERVE_BACKEND_ON_EXIT=true
                dev_log lifecycle "desktop host PID=$APP_PID exited status=$APP_EXIT_STATUS after $CLIENT_CRASH_RESTART_LIMIT replacement launches; preserving backend"
                exit "$APP_EXIT_STATUS"
            fi

            RESTART_DELAY="${CLIENT_CRASH_RESTART_DELAYS[$((CLIENT_CRASH_RESTART_COUNT - 1))]}"
            dev_log lifecycle "desktop host PID=$APP_PID exited status=$APP_EXIT_STATUS; restarting replacement $CLIENT_CRASH_RESTART_COUNT/$CLIENT_CRASH_RESTART_LIMIT in ${RESTART_DELAY}s"
            sleep "$RESTART_DELAY"
            if [ "$INTERRUPTED" = true ]; then
                dev_log lifecycle "Received SIGINT during desktop host restart backoff; running normal cleanup"
                break
            fi
            if ! launch_client; then
                PRESERVE_BACKEND_ON_EXIT=true
                dev_log lifecycle "Replacement desktop host launch failed; preserving backend"
                exit 1
            fi

            if [ -z "${APP_PID:-}" ] || ! kill -0 "$APP_PID" 2>/dev/null; then
                PRESERVE_BACKEND_ON_EXIT=true
                dev_log lifecycle "Replacement desktop host did not provide a live direct-launch PID; preserving backend"
                exit 1
            fi
        done
    else
        dev_log lifecycle "No live desktop host PID; falling back to Ctrl+C-only teardown"
        echo "✨ Development environment ready! Press Ctrl+C to stop the backend and cleanup."
        echo "ℹ️  The desktop host is not running, so quitting it will not stop the backend."
        echo "    Use Ctrl+C here to tear it down."
        while true; do
            sleep 1
            if [ "$INTERRUPTED" = true ]; then
                dev_log lifecycle "Received SIGINT without a tracked desktop host PID; running normal cleanup"
                break
            fi
        done
    fi
fi 