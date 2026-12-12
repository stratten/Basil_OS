#!/usr/bin/env bash
# Starts, stops and restarts the development backend (the Poetry uvicorn process) the same way every time, whoever asks. ./dev.sh uses it for the first start, and the development build of the Mac app uses it when its backend monitor decides the backend has stopped answering, so a development restart behaves like the restart a full build does.
#
#   scripts/dev-backend.sh start <port>   Starts the backend on <port> and returns as soon as it is launched, without waiting for it to be ready. It does not stop anything first.
#   scripts/dev-backend.sh restart        Stops the backend that is running, starts a new one on the same port, and returns 0 once /health answers or 1 if it does not within BASIL_DEV_BACKEND_READY_SECONDS (90 by default).
#   scripts/dev-backend.sh stop           Stops the backend that is running.
#
# The backend's output goes only to a log file, never to this script's own stdout or stderr, so a caller that reads this script's pipes until they close is not held up by the backend that outlives it. Every start writes a new file, "zz. Logs/uvicorn/uvicorn_<launch date>_<launch time>.log", so one run's log never grows into the next. "zz. Logs/uvicorn.log" is a link to the newest of those files, and ./dev.sh shows it in its terminal.
# State files are the ones ./dev.sh already keeps in the repository root: .server_port (the port) and .backend.pid (the backend's pid).
# BASIL_DEV_REPO_ROOT replaces the repository root, so a test can run the script against a stand-in backend.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="${BASIL_DEV_REPO_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd -P)}"
BACKEND_DIR="$REPO_ROOT/backend"
LOG_DIR="$REPO_ROOT/zz. Logs"
# Each start writes its own file in RUNS_DIR. LOG_FILE is the one fixed name ./dev.sh follows, and it always points at the newest run's file.
RUNS_DIR="$LOG_DIR/uvicorn"
LOG_FILE="$LOG_DIR/uvicorn.log"
PID_FILE="$REPO_ROOT/.backend.pid"
PORT_FILE="$REPO_ROOT/.server_port"
FFMPEG_LGPL_PREFIX="${BASIL_FFMPEG_PREFIX:-$REPO_ROOT/build/third_party/ffmpeg-lgpl}"
READY_SECONDS="${BASIL_DEV_BACKEND_READY_SECONDS:-90}"
STOP_GRACE_SECONDS="${BASIL_DEV_BACKEND_STOP_GRACE_SECONDS:-5}"

log() {
    echo "[dev-backend][$(date -u +"%Y-%m-%dT%H:%M:%SZ")] $*" >&2
}

find_poetry() {
    local candidate
    if candidate="$(type -P poetry 2>/dev/null)" && [ -n "$candidate" ]; then
        echo "$candidate"
        return 0
    fi
    for candidate in "$HOME/.local/bin/poetry" "/opt/homebrew/bin/poetry" "/usr/local/bin/poetry"; do
        if [ -x "$candidate" ]; then
            echo "$candidate"
            return 0
        fi
    done
    return 1
}

# Pids listening on a port, one per line.
listening_pids() {
    lsof -ti "tcp:$1" -sTCP:LISTEN 2>/dev/null || true
}

backend_port() {
    local recorded=""
    if [ -f "$PORT_FILE" ]; then
        recorded="$(tr -d '[:space:]' < "$PORT_FILE")"
    fi
    echo "${recorded:-8000}"
}

stop_backend() {
    local port pid pids
    port="$(backend_port)"
    pids=""
    if [ -f "$PID_FILE" ]; then
        pids="$(tr -d '[:space:]' < "$PID_FILE")"
    fi
    pids="$pids $(listening_pids "$port")"

    for pid in $pids; do
        if kill -0 "$pid" 2>/dev/null; then
            log "Asking backend process $pid to stop"
            kill -TERM "$pid" 2>/dev/null || true
        fi
    done

    # A backend whose event loop is frozen ignores a polite stop, so after a short grace period whatever is left is killed.
    local waited=0
    while [ "$waited" -lt "$STOP_GRACE_SECONDS" ]; do
        local alive=false
        for pid in $pids; do
            if kill -0 "$pid" 2>/dev/null; then alive=true; fi
        done
        [ "$alive" = false ] && break
        sleep 1
        waited=$((waited + 1))
    done
    for pid in $pids; do
        if kill -0 "$pid" 2>/dev/null; then
            log "Backend process $pid did not stop; killing it"
            kill -KILL "$pid" 2>/dev/null || true
        fi
    done
    rm -f "$PID_FILE"
}

# Creates the log file for this start, named for the moment it launched, points LOG_FILE at it, and prints the new file's path.
new_run_log() {
    local stamp run_log
    stamp="$(date +"%Y%m%d_%H%M%S")"
    mkdir -p "$RUNS_DIR"
    # Earlier versions appended every run to LOG_FILE itself. A log that has content is moved into RUNS_DIR as it is, so its history is kept, and an empty one is just removed so the link can take its name.
    if [ -f "$LOG_FILE" ] && [ ! -L "$LOG_FILE" ]; then
        if [ -s "$LOG_FILE" ]; then
            mv "$LOG_FILE" "$RUNS_DIR/uvicorn_before_per_run_logs_$stamp.log"
        else
            rm -f "$LOG_FILE"
        fi
    fi
    run_log="$RUNS_DIR/uvicorn_$stamp.log"
    : >> "$run_log"
    # The link is relative, so it stays valid if the repository folder is moved.
    ln -sfn "uvicorn/uvicorn_$stamp.log" "$LOG_FILE"
    echo "$run_log"
}

start_backend() {
    local port="$1"
    local poetry_bin poetry_dir clean_path run_log
    if ! poetry_bin="$(find_poetry)"; then
        log "Poetry was not found on PATH or in its usual install locations"
        return 2
    fi
    poetry_dir="$(dirname "$poetry_bin")"
    # The same minimal PATH the packaged app gives the backend (no Homebrew), plus Poetry's own folder for development.
    clean_path="$poetry_dir:$FFMPEG_LGPL_PREFIX/bin:/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin"

    mkdir -p "$LOG_DIR"
    run_log="$(new_run_log)"
    echo "$port" > "$PORT_FILE"
    cd "$BACKEND_DIR"
    log "Starting backend on port $port (log: $run_log)"
    PYTHONUNBUFFERED=1 QT_MAC_DISABLE_MENUBAR=1 NSApplicationActivationPolicy=1 \
        PYTHONPATH="$BACKEND_DIR/src:$BACKEND_DIR" \
        BASIL_ROTATE_BACKEND_CREDENTIALS=1 BASIL_CREDENTIAL_HOST=client \
        PATH="$clean_path" \
        nohup "$poetry_bin" run python -m uvicorn api.main:app --host 127.0.0.1 --port "$port" --log-level debug --use-colors \
        >> "$run_log" 2>&1 < /dev/null &
    echo "$!" > "$PID_FILE"
    disown "$!" 2>/dev/null || true
    log "Backend launched as pid $(cat "$PID_FILE")"
}

wait_until_ready() {
    local port="$1" waited=0
    while [ "$waited" -lt "$READY_SECONDS" ]; do
        if curl -s -m 2 -o /dev/null -f "http://127.0.0.1:$port/health"; then
            log "Backend answered /health on port $port after ${waited}s"
            return 0
        fi
        if [ -f "$PID_FILE" ] && ! kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
            log "Backend process exited before it became ready; see $LOG_FILE"
            return 1
        fi
        sleep 1
        waited=$((waited + 1))
    done
    log "Backend did not answer /health within ${READY_SECONDS}s; see $LOG_FILE"
    return 1
}

case "${1:-}" in
    start)
        port="${2:-}"
        if ! [[ "$port" =~ ^[0-9]+$ ]]; then
            log "Usage: dev-backend.sh start <port>"
            exit 64
        fi
        start_backend "$port"
        ;;
    restart)
        port="$(backend_port)"
        stop_backend
        start_backend "$port"
        wait_until_ready "$port"
        ;;
    stop)
        stop_backend
        ;;
    *)
        log "Usage: dev-backend.sh start <port> | restart | stop"
        exit 64
        ;;
esac
