#!/bin/bash

# An upgrade also runs this script, with "upgrade" as its first argument, and the new package's postinst.sh puts back everything removed here, so only a real removal acts.
case "${1:-}" in
  remove|purge)
    # The `basil` command that postinst.sh registered, which names the program it points at (electron-builder's own removal script named the link instead, which removes nothing).
    if command -v update-alternatives >/dev/null 2>&1; then
      update-alternatives --remove basil /opt/Basil/basil || true
    fi
    if [ -L /usr/bin/basil ] && [ ! -e /usr/bin/basil ]; then
      rm -f /usr/bin/basil
    fi

    # The AppArmor profile that postinst.sh installed, unloaded first.
    APPARMOR_DST="/etc/apparmor.d/basil"
    if [ -f "${APPARMOR_DST}" ]; then
      if command -v apparmor_parser >/dev/null 2>&1; then
        apparmor_parser -R "${APPARMOR_DST}" || true
      fi
      rm -f "${APPARMOR_DST}"
    fi
    ;;
esac

exit 0
