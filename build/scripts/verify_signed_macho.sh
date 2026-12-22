#!/bin/bash
# Confirms that every Mach-O file inside an app bundle carries a real code signature.
#
# `codesign --deep` only signs nested code bundles, so Mach-O files under Contents/Resources stay unsigned, and deep_sign_app.sh signs the rest through `find -exec`, which discards a failing codesign. This check reads each file's signature back so neither gap can reach notarization unnoticed.
#
# Usage: verify_signed_macho.sh <app_path> [--release]
#   Default   every Mach-O file is signed and none is only linker-signed.
#   --release also requires the hardened runtime, a secure timestamp, a Developer ID Application authority, and one team identifier across the whole bundle. Apple's notary service rejects a bundle that fails any of these.

set -uo pipefail

# Worker mode, run in parallel by the driver below. It prints one line per file: "SKIP", "OK<TAB>team", or "FAIL<TAB>reason: path".
if [[ "${1:-}" == "--check-one" ]]; then
    release="$2"
    shift 2
    for file in "$@"; do
        if ! file -b "$file" | grep -q "Mach-O"; then
            printf 'SKIP\n'
            continue
        fi
        details="$(codesign -dvv "$file" 2>&1)"
        if [[ "$details" == *"not signed at all"* ]]; then
            printf 'FAIL\tunsigned: %s\n' "$file"
            continue
        fi
        if [[ "$details" == *"linker-signed"* ]]; then
            printf 'FAIL\tonly linker-signed: %s\n' "$file"
            continue
        fi
        if [[ "$release" == "true" ]]; then
            problem=""
            code_directory="$(printf '%s\n' "$details" | grep '^CodeDirectory' | head -n 1)"
            [[ "$code_directory" == *"runtime"* ]] || problem="no hardened runtime"
            printf '%s\n' "$details" | grep -q '^Timestamp=' || problem="no secure timestamp"
            printf '%s\n' "$details" | grep -q '^Authority=Developer ID Application' || problem="not signed by a Developer ID Application identity"
            if [[ -n "$problem" ]]; then
                printf 'FAIL\t%s: %s\n' "$problem" "$file"
                continue
            fi
            printf 'OK\t%s\n' "$(printf '%s\n' "$details" | sed -n 's/^TeamIdentifier=//p' | head -n 1)"
        else
            printf 'OK\t\n'
        fi
    done
    exit 0
fi

APP_PATH=""
RELEASE=false
while [[ $# -gt 0 ]]; do
    case "$1" in
        --release) RELEASE=true; shift ;;
        -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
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

if [[ -z "$APP_PATH" ]]; then
    echo "Usage: $0 <app_path> [--release]" >&2
    exit 64
fi
if [[ ! -d "$APP_PATH" ]]; then
    echo "Error: app not found at $APP_PATH" >&2
    exit 66
fi

SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
results="$(mktemp)"
trap 'rm -f "$results"' EXIT

find "$APP_PATH" -type f -print0 | xargs -0 -n 25 -P 8 "$SELF" --check-one "$RELEASE" > "$results"

checked="$(grep -c '^OK' "$results" || true)"
failure_lines="$(grep '^FAIL' "$results" | cut -f2- || true)"
failed="$(printf '%s' "$failure_lines" | grep -c . || true)"
problems=()

if [[ "$RELEASE" == "true" ]]; then
    unique_teams="$(grep '^OK' "$results" | cut -f2 | sort -u)"
    if [[ "$(printf '%s\n' "$unique_teams" | grep -c .)" -ne 1 || "$unique_teams" == "not set" ]]; then
        problems+=("the bundle does not carry exactly one team identifier: $(printf '%s' "$unique_teams" | tr '\n' ' ')")
    fi
fi

total=$((checked + failed))
if [[ "$total" -eq 0 ]]; then
    echo "Error: no Mach-O files found under $APP_PATH" >&2
    exit 1
fi

if [[ "$failed" -gt 0 || "${#problems[@]}" -gt 0 ]]; then
    echo "❌ $failed signature problem(s) among $total Mach-O files:" >&2
    printf '%s\n' "$failure_lines" | awk 'NR <= 30 { print "  " $0 }' >&2
    if [[ "$failed" -gt 30 ]]; then
        echo "  … and $((failed - 30)) more" >&2
    fi
    if [[ "${#problems[@]}" -gt 0 ]]; then
        printf '  %s\n' "${problems[@]}" >&2
    fi
    exit 1
fi

if [[ "$RELEASE" == "true" ]]; then
    echo "✅ All $total Mach-O files are signed for release (hardened runtime, timestamp, Developer ID, one team)."
else
    echo "✅ All $total Mach-O files are signed."
fi
