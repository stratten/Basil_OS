#!/usr/bin/env bash
# Stages the Python backend bundle into desktop/resources/backend, which electron-builder ships as Contents/Resources/backend.
#
# The backend bundle is the same `backend` folder the Swift app ships in its Resources: relocatable Python with its site-packages, the backend source, FFmpeg and Tesseract, the shared libraries they load, and the wake-word models. `build/scripts/build_backend.sh` produces it.
#
#   scripts/stage-desktop-backend.sh --from <backend folder>   stage an existing bundle, for example build/outputs/<stamp>/backend or a Basil.app's Contents/Resources/backend
#   scripts/stage-desktop-backend.sh --build                   build one with build_backend.sh (long: it installs every Python dependency), then stage it
#
# On macOS this script stages the bundle and then makes it safe to sign: it creates the library links that start_backend.sh would otherwise create inside the installed app at launch, and it refuses a bundle that loads libraries from outside the bundle. On Linux, --build runs build/scripts/build_backend_portable.py, which checks the bundle with ldd itself. A Windows bundle is built with that script directly, because this one is a bash script.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${REPO_ROOT}/desktop/resources/backend"
BUILD_DEST="${REPO_ROOT}/build/outputs/desktop-backend"

usage() {
  echo "Usage: $0 --from <backend folder> | --build" >&2
}

SOURCE=""
BUILD=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --from)
      SOURCE="${2:-}"
      shift 2 || { usage; exit 64; }
      ;;
    --build)
      BUILD=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      usage
      exit 64
      ;;
  esac
done

if [[ -n "$SOURCE" && "$BUILD" == true ]] || [[ -z "$SOURCE" && "$BUILD" != true ]]; then
  usage
  exit 64
fi

HOST_OS="$(uname -s)"
if [[ "${HOST_OS}" != "Darwin" && "${HOST_OS}" != "Linux" ]]; then
  echo "This script stages a backend bundle on macOS and Linux. On Windows run build/scripts/build_backend_portable.py --target win-x64|win-arm64 and copy its output to desktop/resources/backend." >&2
  exit 69
fi

if [[ "$BUILD" == true ]]; then
  # Never build while the owner's release build is running, since both use build/.
  if pgrep -fl "build_app.sh|notarytool" >/dev/null 2>&1; then
    echo "A release build or notarization (build_app.sh or notarytool) is running. Wait for it to finish before building a backend bundle." >&2
    exit 75
  fi
  rm -rf "${BUILD_DEST}"
  if [[ "${HOST_OS}" == "Darwin" ]]; then
    bash "${REPO_ROOT}/build/scripts/prepare_relocatable_python.sh"
    bash "${REPO_ROOT}/build/scripts/build_backend.sh" "${BUILD_DEST}"
  else
    case "$(uname -m)" in
      x86_64) LINUX_TARGET="linux-x64" ;;
      aarch64|arm64) LINUX_TARGET="linux-arm64" ;;
      *) echo "No Linux backend bundle is built for $(uname -m)." >&2; exit 69 ;;
    esac
    python3 "${REPO_ROOT}/build/scripts/build_backend_portable.py" --target "${LINUX_TARGET}" --output "${BUILD_DEST}"
  fi
  SOURCE="${BUILD_DEST}"
fi

if [[ ! -d "${SOURCE}" ]]; then
  echo "Backend folder not found: ${SOURCE}" >&2
  exit 66
fi
SOURCE="$(cd "${SOURCE}" && pwd)"
for required in python/bin/python3 src/api/main.py bin/ffmpeg dependencies/libs; do
  if [[ ! -e "${SOURCE}/${required}" ]]; then
    echo "Not a backend bundle: ${SOURCE}/${required} is missing." >&2
    exit 66
  fi
done

echo "Staging ${SOURCE} into ${DEST}"
rm -rf "${DEST}"
mkdir -p "${DEST}"
# An APFS clone shares the data blocks, so a 2 GB bundle costs no extra space and no copy time; other volumes get a normal copy.
if [[ "${HOST_OS}" == "Darwin" ]]; then
  cp -cR "${SOURCE}/." "${DEST}/" 2>/dev/null || { rm -rf "${DEST}"; mkdir -p "${DEST}"; cp -R "${SOURCE}/." "${DEST}/"; }
else
  cp -a "${SOURCE}/." "${DEST}/"
fi

# Build leftovers and the Swift app's launcher, which this host replaces with its own launch plan.
rm -rf "${DEST}/backend_build.log" "${DEST}/start_backend.sh" "${DEST}/tesseract_cmake_build"

SITE_PACKAGES="${DEST}/python/lib/python3.11/site-packages"
SOUNDFILE_DIR="${SITE_PACKAGES}/_soundfile_data"
SITE_LIB_DIR="${SITE_PACKAGES}/lib"
if [[ "${HOST_OS}" == "Darwin" ]]; then
mkdir -p "${SITE_LIB_DIR}"

# libsndfile finds its codecs through @rpath (@loader_path/../lib), which is site-packages/lib. start_backend.sh links them there when the Swift app launches; doing it here keeps the signed bundle unchanged at runtime. The links are relative, so they stay valid wherever the app is installed.
for libname in libogg.0.dylib libvorbis.0.dylib libvorbisenc.2.dylib libFLAC.14.dylib libopus.0.dylib libmpg123.0.dylib libmp3lame.0.dylib; do
  link="${SITE_LIB_DIR}/${libname}"
  [[ -e "${link}" || -L "${link}" ]] && continue
  if [[ -f "${SOUNDFILE_DIR}/${libname}" ]]; then
    ln -s "../_soundfile_data/${libname}" "${link}"
  elif [[ -f "${DEST}/dependencies/libs/${libname}" ]]; then
    ln -s "../../../../../dependencies/libs/${libname}" "${link}"
  fi
done

# soundfile asks for the architecture-specific name of libsndfile.
if [[ -f "${SOUNDFILE_DIR}/libsndfile.dylib" && ! -e "${SOUNDFILE_DIR}/libsndfile_arm64.dylib" && ! -L "${SOUNDFILE_DIR}/libsndfile_arm64.dylib" ]]; then
  ln -s "libsndfile.dylib" "${SOUNDFILE_DIR}/libsndfile_arm64.dylib"
fi
fi

# Every link must lead somewhere inside the bundle and nowhere else.
broken="$(find "${DEST}" -type l ! -exec test -e {} \; -print | head -5)"
if [[ -n "${broken}" ]]; then
  echo "Staged bundle has links that lead nowhere:" >&2
  echo "${broken}" >&2
  exit 1
fi
absolute="$(find "${DEST}" -type l -lname '/*' -print | head -5)"
if [[ -n "${absolute}" ]]; then
  echo "Staged bundle has absolute links, which break when the app is moved:" >&2
  echo "${absolute}" >&2
  exit 1
fi

if [[ "${HOST_OS}" == "Darwin" ]]; then
  bash "${REPO_ROOT}/build/scripts/verify_bundle_self_contained.sh" "${DEST}"
fi
echo "Staged backend: $(du -sh "${DEST}" | awk '{print $1}') in ${DEST}"
