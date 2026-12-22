#!/usr/bin/env bash
# Stage built web-component bundles, canonical 27-state tray icons, app icons,
# and the compiled OS-native helper binary into desktop/resources/ and desktop/build/.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RESOURCES_SRC="${REPO_ROOT}/shared-assets"
DESKTOP_DIR="${REPO_ROOT}/desktop"
WEB_ASSETS_DST="${DESKTOP_DIR}/resources/web-assets"
TRAY_ICONS_DST="${DESKTOP_DIR}/resources/tray-icons"
HELPER_DST="${DESKTOP_DIR}/resources/native-helper"
BUILD_ICONS_DST="${DESKTOP_DIR}/build"

mkdir -p "${WEB_ASSETS_DST}" "${TRAY_ICONS_DST}" "${HELPER_DST}" "${BUILD_ICONS_DST}"

# 1. Stage every built *Assets directory from shared-assets/.
for dir in "${RESOURCES_SRC}"/*Assets; do
  [ -d "${dir}" ] || continue
  base="$(basename "${dir}")"
  rm -rf "${WEB_ASSETS_DST:?}/${base}"
  cp -R "${dir}" "${WEB_ASSETS_DST}/${base}"
done

# 2. Stage all 27 canonical StatusBarIcon_T*_M*_B*.png tray icons + fallback icons.
cp "${RESOURCES_SRC}"/StatusBarIcon*.png "${TRAY_ICONS_DST}/"

# 3. Stage macOS/Linux base app icons into desktop/build/ and desktop/resources/tray-icons/.
[ -f "${RESOURCES_SRC}/AppIcon.icns" ] && cp "${RESOURCES_SRC}/AppIcon.icns" "${BUILD_ICONS_DST}/icon.icns"
[ -f "${RESOURCES_SRC}/DockIcon.png" ] && cp "${RESOURCES_SRC}/DockIcon.png" "${BUILD_ICONS_DST}/icon.png" && cp "${RESOURCES_SRC}/DockIcon.png" "${TRAY_ICONS_DST}/DockIcon.png"

# 4. Build and stage the host OS native helper binary.
OS_NAME="$(uname -s)"
if [ "${OS_NAME}" = "Darwin" ]; then
  swift build --package-path "${REPO_ROOT}/native-helpers/macos" -c release
  # Copy beside the destination and rename over it, so a helper that is running keeps its original file instead of being overwritten in place.
  cp "${REPO_ROOT}/native-helpers/macos/.build/release/BasilMacHelper" "${HELPER_DST}/BasilMacHelper.staging"
  chmod +x "${HELPER_DST}/BasilMacHelper.staging"
  mv -f "${HELPER_DST}/BasilMacHelper.staging" "${HELPER_DST}/BasilMacHelper"
elif [ "${OS_NAME}" = "Linux" ]; then
  cargo build --manifest-path "${REPO_ROOT}/native-helpers/linux/Cargo.toml" --release
  cp "${REPO_ROOT}/native-helpers/linux/target/release/basil-linux-helper" "${HELPER_DST}/basil-linux-helper"
  chmod +x "${HELPER_DST}/basil-linux-helper"
elif [[ "${OS_NAME}" == MINGW* || "${OS_NAME}" == MSYS* || "${OS_NAME}" == CYGWIN* ]]; then
  cargo build --manifest-path "${REPO_ROOT}/native-helpers/windows/Cargo.toml" --release
  cp "${REPO_ROOT}/native-helpers/windows/target/release/basil-win-helper.exe" "${HELPER_DST}/basil-win-helper.exe"
fi

echo "Staged desktop resources into ${DESKTOP_DIR}/resources"
