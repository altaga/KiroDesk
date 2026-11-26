#!/usr/bin/env bash
# Allows Kiro's local command sandbox (bubblewrap) on Ubuntu 23.10+/24.04.
#
# AppArmor blocks unprivileged user namespaces for programs without a profile, so `bwrap` cannot
# start. This installs a profile for /usr/bin/bwrap only; the global restriction stays on.
# Run it on the board as a user that can use sudo. It is safe to run more than once.
set -euo pipefail

PROFILE=/etc/apparmor.d/bwrap

command -v bwrap >/dev/null || { echo "bwrap is not installed (sudo apt install bubblewrap)."; exit 1; }
command -v apparmor_parser >/dev/null || { echo "AppArmor tools are not installed; nothing to do."; exit 1; }

echo "Installing $PROFILE"
sudo tee "$PROFILE" >/dev/null <<'EOF'
abi <abi/4.0>,
include <tunables/global>
profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/bwrap>
}
EOF

sudo apparmor_parser -r "$PROFILE"
echo "Profile loaded."

if bwrap --ro-bind / / --unshare-user --dev /dev true 2>/dev/null; then
  echo "OK: bwrap can now start. You can now set KIRO_SANDBOX=true in apps/api/.env and restart kirodesk-api."
else
  echo "bwrap still cannot start. Check: sudo dmesg | grep -i apparmor | tail"
  exit 2
fi
