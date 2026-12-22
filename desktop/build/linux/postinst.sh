#!/usr/bin/env bash
set -euo pipefail

# L6 Ubuntu 24.04/26.04 Chromium sandbox configuration (NEVER passes --no-sandbox).
APP_DIR="/opt/Basil"
SANDBOX_BIN="${APP_DIR}/chrome-sandbox"
APPARMOR_SRC="${APP_DIR}/resources/apparmor-basil"
APPARMOR_DST="/etc/apparmor.d/basil"

# The `basil` command on the PATH. electron-builder's own install script makes this link, and this script replaces it; postrm.sh removes it.
if command -v update-alternatives >/dev/null 2>&1; then
  update-alternatives --install /usr/bin/basil basil "${APP_DIR}/basil" 100 || ln -sf "${APP_DIR}/basil" /usr/bin/basil
else
  ln -sf "${APP_DIR}/basil" /usr/bin/basil
fi

if [ -f "${SANDBOX_BIN}" ]; then
  chown root:root "${SANDBOX_BIN}"
  chmod 4755 "${SANDBOX_BIN}"
fi

if [ -f "${APPARMOR_SRC}" ] && [ -d "/etc/apparmor.d" ]; then
  cp "${APPARMOR_SRC}" "${APPARMOR_DST}"
  chmod 644 "${APPARMOR_DST}"
  if command -v apparmor_parser >/dev/null 2>&1; then
    apparmor_parser -r "${APPARMOR_DST}" || true
  fi
fi
