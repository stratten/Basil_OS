#!/usr/bin/env bash
# Sourced by dev.sh, not run. Decides, once per poll, whether a backend that has not answered /health yet is still starting or has failed.
#
# The backend cannot answer /health until every startup step is done, so a launcher that only polls /health cannot tell a backend that is busy migrating a large database from one that is hung. The backend writes a key=value progress file instead (see backend/src/api/core/runtime/startup_progress.py): its pid, the step it is in, when the step began, and a heartbeat refreshed every second.
#
# backend_startup_verdict <pid> <progress_file> <wait_started_epoch> <launched_after_epoch>
#   sets STARTUP_VERDICT to "waiting" or "failed"
#   sets STARTUP_STATUS to a one-line description of what the backend is doing
#   sets STARTUP_REASON to why it failed, when it did
#
# A progress file belongs to this launch when its pid is <pid>, or when it started after <launched_after_epoch>. That second test covers a launcher whose recorded pid is a wrapper process (for example `poetry run`) and not the Python process.
#
# Limits, all overridable from the environment:
#   BASIL_STARTUP_STALL_SECONDS       heartbeat older than this means the process is hung (default 60)
#   BASIL_STARTUP_PHASE_LIMIT_SECONDS one step running longer than this is treated as stuck (default 900)
#   BASIL_STARTUP_NO_PROGRESS_SECONDS no progress file for this launch after this long means an older backend (default 60)
#   BASIL_STARTUP_READY_GRACE_SECONDS a backend that says it is ready but still does not answer /health after this long has failed (default 30)
#
# Written for bash 3.2, the version macOS ships.

# Prints the value of one key in the progress file, or nothing when the file or key is missing. It always succeeds, so a caller running under `set -e` is not stopped by a backend that has not written the file yet.
startup_progress_field() {
    local file="$1" key="$2"
    [ -f "$file" ] || return 0
    # Quitting at the first match avoids a pipe to `head`, which can fail under `set -o pipefail`.
    sed -n "/^${key}=/{s/^${key}=//p;q;}" "$file"
}

# Prints the whole-seconds part of a number, or 0 when it is not one.
startup_whole_seconds() {
    local value="${1%%.*}"
    case "$value" in
        ''|*[!0-9]*) echo 0 ;;
        *) echo "$value" ;;
    esac
}

backend_startup_verdict() {
    local pid="$1" file="$2" wait_started="$3" launched_after="$4"
    local stall_limit="${BASIL_STARTUP_STALL_SECONDS:-60}"
    local phase_limit="${BASIL_STARTUP_PHASE_LIMIT_SECONDS:-900}"
    local silent_limit="${BASIL_STARTUP_NO_PROGRESS_SECONDS:-60}"
    local ready_grace="${BASIL_STARTUP_READY_GRACE_SECONDS:-30}"
    local now record_pid started_at state phase detail updated_at phase_started_at mine
    local started_whole updated_whole phase_started_whole

    STARTUP_VERDICT="waiting"
    STARTUP_STATUS=""
    STARTUP_REASON=""
    now="$(date +%s)"
    wait_started="$(startup_whole_seconds "$wait_started")"
    if [ -n "$launched_after" ]; then
        launched_after="$(startup_whole_seconds "$launched_after")"
    fi

    record_pid="$(startup_progress_field "$file" pid)"
    started_at="$(startup_progress_field "$file" started_at)"
    started_whole="$(startup_whole_seconds "$started_at")"
    mine=0
    if [ -n "$record_pid" ]; then
        if [ "$record_pid" = "$pid" ]; then
            mine=1
        elif [ -n "$launched_after" ] && [ "$started_whole" -ge $((launched_after - 2)) ]; then
            mine=1
        fi
    fi

    if [ "$mine" -eq 0 ]; then
        STARTUP_STATUS="waiting for the backend to report startup progress"
        if [ $((now - wait_started)) -ge "$silent_limit" ]; then
            STARTUP_VERDICT="failed"
            STARTUP_REASON="the backend reported no startup progress in $((now - wait_started))s, so it never got as far as starting up"
        fi
        return 0
    fi

    state="$(startup_progress_field "$file" state)"
    phase="$(startup_progress_field "$file" phase)"
    detail="$(startup_progress_field "$file" detail)"
    updated_whole="$(startup_whole_seconds "$(startup_progress_field "$file" updated_at)")"
    phase_started_whole="$(startup_whole_seconds "$(startup_progress_field "$file" phase_started_at)")"
    [ -n "$phase" ] || phase="starting"

    case "$state" in
        failed)
            STARTUP_VERDICT="failed"
            STARTUP_REASON="the backend reported a failure during '$phase': ${detail:-no detail given}"
            return 0
            ;;
        ready)
            STARTUP_STATUS="reported ready, waiting for /health to answer"
            if [ $((now - phase_started_whole)) -ge "$ready_grace" ]; then
                STARTUP_VERDICT="failed"
                STARTUP_REASON="the backend reported ready $((now - phase_started_whole))s ago but /health still does not answer"
            fi
            return 0
            ;;
    esac

    STARTUP_STATUS="$phase ($((now - phase_started_whole))s in this step, $((now - started_whole))s since start)"
    if [ $((now - updated_whole)) -ge "$stall_limit" ]; then
        STARTUP_VERDICT="failed"
        STARTUP_REASON="the backend has not updated its startup progress for $((now - updated_whole))s, so it is hung in '$phase'"
    elif [ $((now - phase_started_whole)) -ge "$phase_limit" ]; then
        STARTUP_VERDICT="failed"
        STARTUP_REASON="the backend has been in '$phase' for $((now - phase_started_whole))s, which is past the ${phase_limit}s limit for one step"
    fi
    return 0
}

# Prints what a person needs after a failed start: the reason, where the log is, and the warnings and errors from it before the plain tail.
print_backend_startup_failure() {
    local reason="$1" log_file="$2"
    echo "❌ Error: Backend failed to start: $reason"
    echo "📝 Full log: $log_file"
    if [ -f "$log_file" ]; then
        echo "⚠️ Last warnings and errors in the log:"
        # `grep` exits 1 when nothing matches, which must not end a launcher that runs under `set -e`.
        { grep -E " (WARNING|ERROR|CRITICAL) |Traceback|Error:" "$log_file" 2>/dev/null || true; } | tail -n 15 | cut -c1-300
        echo "📄 Last 15 lines of the log:"
        tail -n 15 "$log_file" 2>/dev/null | cut -c1-300 || true
    else
        echo "(The log file does not exist.)"
    fi
}
