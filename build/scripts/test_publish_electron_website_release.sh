#!/usr/bin/env bash
set -euo pipefail

# Exercises build/scripts/publish_electron_website_release.sh with a fake app bundle, a stub sign_update, and a stub s3cmd on PATH, so feed generation, validation, and upload order are checked without credentials, a notarized build, or any network access.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

failures=0
check() {
    local description="$1"
    shift
    if "$@"; then
        echo "PASS: $description"
    else
        echo "FAIL: $description" >&2
        failures=$((failures + 1))
    fi
}

readonly BASE="https://downloads.example.com"
readonly OUT="$WORK/signed"
mkdir -p "$OUT/Basil.app/Contents/Resources" "$WORK/bin"
PLIST="$OUT/Basil.app/Contents/Info.plist"
for entry in "CFBundleShortVersionString string 1.4.0" "CFBundleVersion string 202612171200" "SUFeedURL string $BASE/appcast.xml"; do
    /usr/libexec/PlistBuddy -c "Add :${entry%% *} ${entry#* }" "$PLIST" > /dev/null
done
printf 'provider: generic\nurl: %s\n' "$BASE" > "$OUT/Basil.app/Contents/Resources/app-update.yml"
printf 'fake dmg' > "$OUT/Basil-electron-1.4.0.dmg"
printf 'fake zip' > "$OUT/Basil-electron-1.4.0-arm64-mac.zip"
printf -- '- First change\n' > "$WORK/notes.txt"

cat > "$WORK/sign_update" <<'STUB'
#!/usr/bin/env bash
printf 'sparkle:edSignature="STUBSIGNATURE" length="%s"\n' "$(wc -c < "${@: -1}" | tr -d ' ')"
STUB
cat > "$WORK/bin/s3cmd" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$S3_LOG"
STUB
chmod +x "$WORK/sign_update" "$WORK/bin/s3cmd"

run_publish() {
    PATH="$WORK/bin:$PATH" \
    S3_LOG="$WORK/s3.log" \
    BASIL_SPARKLE_SIGN_TOOL="$WORK/sign_update" \
    BASIL_RELEASE_NOTES_FILE="$WORK/notes.txt" \
    BASIL_RELEASE_DOWNLOAD_BASE_URL="$BASE/" \
    BASIL_APPCAST_PATH="$WORK/appcast.xml" \
    BASIL_UPDATE_MANIFEST_PATH="$WORK/latest-mac.yml" \
    "$SCRIPT_DIR/publish_electron_website_release.sh" --output-dir "$OUT" --version 1.4.0 "$@"
}

# Case 1: without --upload the feeds are written and nothing is published.
: > "$WORK/s3.log"
run_publish > "$WORK/case1.out" 2>&1 || { cat "$WORK/case1.out" >&2; exit 1; }
check "the appcast lists the DMG at the website URL" grep -qF "$BASE/releases/Basil-1.4.0.dmg" "$WORK/appcast.xml"
check "latest-mac.yml names the zip at the website URL" grep -qF "url: $BASE/releases/Basil-1.4.0-arm64-mac.zip" "$WORK/latest-mac.yml"
check "no upload ran without --upload" test ! -s "$WORK/s3.log"
check "the commands to run by hand are printed" grep -qF "s3cmd put" "$WORK/case1.out"

# Case 2: --upload sends each file before the feed that names it, appcast.xml last.
: > "$WORK/s3.log"
BASIL_DO_SPACES_BUCKET=test-bucket run_publish --upload > "$WORK/case2.out" 2>&1 || { cat "$WORK/case2.out" >&2; exit 1; }
targets="$(awk '{print $3}' "$WORK/s3.log" | tr '\n' ' ')"
expected="s3://test-bucket/releases/Basil-1.4.0-arm64-mac.zip s3://test-bucket/releases/Basil-1.4.0.dmg s3://test-bucket/Basil-latest.dmg s3://test-bucket/latest-mac.yml s3://test-bucket/appcast.xml "
check "upload order is zip, versioned DMG, latest DMG, latest-mac.yml, appcast.xml" test "$targets" = "$expected"

# Case 3: refusals.
refuses() {
    local expected_text="$1"
    shift
    if "$@" > "$WORK/refusal.out" 2>&1; then
        return 1
    fi
    grep -qF "$expected_text" "$WORK/refusal.out"
}
check "--upload without a bucket is refused" refuses "BASIL_DO_SPACES_BUCKET" run_publish --upload
cp "$OUT/Basil-electron-1.4.0.dmg" "$OUT/Basil-electron-1.5.0.dmg"
cp "$OUT/Basil-electron-1.4.0-arm64-mac.zip" "$OUT/Basil-electron-1.5.0-arm64-mac.zip"
check "files named for a version the app does not carry are refused" refuses "not 1.5.0" env PATH="$PATH" BASIL_RELEASE_NOTES_FILE="$WORK/notes.txt" BASIL_RELEASE_DOWNLOAD_BASE_URL="$BASE" "$SCRIPT_DIR/publish_electron_website_release.sh" --output-dir "$OUT" --version 1.5.0
/usr/libexec/PlistBuddy -c "Set :SUFeedURL https://other.example.com/appcast.xml" "$PLIST"
check "an app whose feed is another site is refused" refuses "this release publishes to" run_publish

if [[ "$failures" -ne 0 ]]; then
    echo "$failures check(s) failed." >&2
    exit 1
fi
echo "All publish_electron_website_release checks passed."
