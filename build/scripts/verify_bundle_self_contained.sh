#!/usr/bin/env bash
set -euo pipefail

# Fails when any Mach-O file under the given directory loads a library by an absolute path outside macOS. Such a path exists only on the build machine, so the library fails to load on other Macs. LC_RPATH entries are not checked because dyld skips search paths that do not exist.

if [[ $# -ne 1 ]]; then
    echo "Usage: $0 <path/to/App.app or bundle directory>" >&2
    exit 2
fi

if [[ ! -d "${1%/}" ]]; then
    echo "Bundle not found: ${1%/}" >&2
    exit 1
fi
BUNDLE_PATH="$(cd "${1%/}" && pwd -P)"
readonly BUNDLE_PATH

offenders="$(mktemp)"
scratch="$(mktemp -d)"
trap 'rm -rf "$offenders" "$scratch"' EXIT
checked=0

while IFS= read -r -d '' file; do
    [[ "$(file -b --mime-type "$file")" == "application/x-mach-binary" ]] || continue
    checked=$((checked + 1))
    # otool reads a name that ends in ")" as "archive(member)" and cannot open the file, which is how Electron names its helper executables, for example "Basil Helper (Plugin)". Such a file is read through a plainly named link instead.
    scan_target="$file"
    if [[ "$file" == *")" ]]; then
        scan_target="$scratch/scan-target"
        ln -sf "$file" "$scan_target"
    fi
    otool -l "$scan_target" | awk '
        /^ *cmd LC_(LOAD|LOAD_WEAK|REEXPORT|LAZY_LOAD|LOAD_UPWARD)_DYLIB$/ { want = 1; next }
        /^ *cmd / { want = 0 }
        want == 1 && $1 == "name" { print $2; want = 0 }
    ' | while IFS= read -r dependency; do
        case "$dependency" in
            @rpath/*|@loader_path/*|@executable_path/*|/usr/lib/*|/System/Library/*) ;;
            *) printf '%s -> %s\n' "${file#"$BUNDLE_PATH"/}" "$dependency" >> "$offenders" ;;
        esac
    done
done < <(find "$BUNDLE_PATH" -type f \( -name '*.dylib' -o -name '*.so' -o -perm -111 \) -print0)

if [[ -s "$offenders" ]]; then
    echo "Found $(wc -l < "$offenders" | tr -d ' ') library references that resolve only on the build machine:" >&2
    cat "$offenders" >&2
    exit 1
fi

if [[ "$checked" -eq 0 ]]; then
    echo "No Mach-O files found under $BUNDLE_PATH." >&2
    exit 1
fi

echo "Checked $checked Mach-O files; every library reference resolves inside the bundle or macOS."
