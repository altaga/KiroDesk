#!/usr/bin/env bash
# Turns a stock 64-bit Linux board (Raspberry Pi OS Bookworm, Jetson Ubuntu 22.04) into a KiroDesk node.
# Run it from a checkout of this repository, as a user with sudo:
#   sudo ./software/install-node.sh [--ollama] [--sandbox]
#
# It installs system packages, Python 3.11, kiro-cli, the edge API and the relay agent, then starts both
# as systemd services. It never prints the generated secret and never opens an inbound port.
set -euo pipefail

INSTALL_DIR=/opt/kiro-desk
CONF_DIR=/etc/kiro-desk
DATA_DIR=/var/lib/kiro-desk
SVC_USER=kirodesk
WITH_OLLAMA=false
WITH_SANDBOX=false

for arg in "$@"; do
  case "$arg" in
    --ollama) WITH_OLLAMA=true ;;
    --sandbox) WITH_SANDBOX=true ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
[ "$(uname -m)" = "aarch64" ] || { echo "This script targets aarch64 boards; found $(uname -m)." >&2; exit 1; }

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[ -f "$REPO_ROOT/apps/api/requirements.txt" ] || { echo "Run this script from a full KiroDesk checkout." >&2; exit 1; }

# kiro-cli needs glibc 2.34 or newer. The original Jetson Nano (JetPack 4, Ubuntu 18.04) has 2.27.
glibc="$(ldd --version | head -n1 | grep -oE '[0-9]+\.[0-9]+$')"
if [ "$(printf '%s\n2.34\n' "$glibc" | sort -V | head -n1)" != "2.34" ]; then
  echo "glibc $glibc is too old for kiro-cli (needs 2.34+). See software/jetson/TUTORIAL.md." >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends ca-certificates curl git openssl unzip procps rsync \
  python3-venv python3-pip

# Python 3.11 or newer: Bookworm has it; Ubuntu 22.04 (Jetson) needs the deadsnakes archive.
PY=""
for candidate in python3.12 python3.11; do
  command -v "$candidate" >/dev/null 2>&1 && { PY="$candidate"; break; }
done
if [ -z "$PY" ]; then
  if command -v add-apt-repository >/dev/null 2>&1 || apt-get install -y software-properties-common; then
    add-apt-repository -y ppa:deadsnakes/ppa
    apt-get update
    apt-get install -y python3.11 python3.11-venv
    PY=python3.11
  fi
fi
[ -n "$PY" ] || { echo "Could not find or install Python 3.11+." >&2; exit 1; }

if [ "$WITH_SANDBOX" = true ]; then apt-get install -y --no-install-recommends bubblewrap; fi

id "$SVC_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$SVC_USER"
mkdir -p "$INSTALL_DIR" "$CONF_DIR" "$DATA_DIR/projects" "$DATA_DIR/audit"

# Application files. .kiro is the workspace Kiro reads (steering, hooks, agents); the guard hook is mandatory.
mkdir -p "$INSTALL_DIR/apps"
rsync -a --exclude '__pycache__' --exclude '.env*' --exclude '.venv' --exclude 'data' \
  "$REPO_ROOT/apps/api" "$REPO_ROOT/apps/board-agent" "$REPO_ROOT/apps/board-mcp" "$INSTALL_DIR/apps/"
rsync -a --exclude 'audit' "$REPO_ROOT/.kiro" "$INSTALL_DIR/"
ln -sfn "$DATA_DIR/audit" "$INSTALL_DIR/.kiro/audit"

"$PY" -m venv "$INSTALL_DIR/.venv"
"$INSTALL_DIR/.venv/bin/pip" install --upgrade pip
"$INSTALL_DIR/.venv/bin/pip" install -r "$INSTALL_DIR/apps/api/requirements.txt" \
  -r "$INSTALL_DIR/apps/board-agent/requirements.txt"

# kiro-cli for the service user.
if ! sudo -u "$SVC_USER" -H bash -c 'command -v kiro-cli || test -x "$HOME/.local/bin/kiro-cli"' >/dev/null 2>&1; then
  sudo -u "$SVC_USER" -H bash -c 'curl -fsSL https://cli.kiro.dev/install | bash'
fi

if [ "$WITH_OLLAMA" = true ] && ! command -v ollama >/dev/null 2>&1; then
  curl -fsSL https://ollama.com/install.sh | sh
  sudo -u "$SVC_USER" -H ollama pull qwen2.5:1.5b || echo "Pull the model later: ollama pull qwen2.5:1.5b" >&2
fi

# Secrets: one shared token for the API and the agent. Written to 0600 files, never printed.
if [ ! -f "$CONF_DIR/api.env" ]; then
  token="$(openssl rand -base64 36)"
  umask 077
  {
    echo "KIRODESK_OPERATOR_TOKEN=$token"
    echo "KIRO_ENGINE_MODE=kiro_cli"
    if [ "$WITH_OLLAMA" = true ]; then echo "KIRODESK_LOCAL_INFERENCE=on"; else echo "KIRODESK_LOCAL_INFERENCE=auto"; fi
    echo "KIRO_WORKSPACE_ROOT=$INSTALL_DIR"
    echo "KIRODESK_PROJECTS_ROOT=$DATA_DIR/projects"
    echo "KIRODESK_DB_PATH=$DATA_DIR/kirodesk.db"
    echo "KIRODESK_NODE_NAME=$(hostname)"
    echo "KIRO_SANDBOX=$WITH_SANDBOX"
  } > "$CONF_DIR/api.env"
  { echo "KIRODESK_OPERATOR_TOKEN=$token"; echo "LOCAL_API_URL=http://127.0.0.1:8000"; } > "$CONF_DIR/agent.env"
  unset token
fi
chown -R "$SVC_USER:$SVC_USER" "$DATA_DIR" "$INSTALL_DIR"
chown root:"$SVC_USER" "$CONF_DIR/api.env" "$CONF_DIR/agent.env"
chmod 640 "$CONF_DIR/api.env"
# The agent writes DEVICE_TOKEN here when you pair, so the service user must be able to write it.
chown "$SVC_USER:$SVC_USER" "$CONF_DIR/agent.env"; chmod 600 "$CONF_DIR/agent.env"

install -m 0644 "$REPO_ROOT/software/systemd/kirodesk-api.service" /etc/systemd/system/kirodesk-api.service
install -m 0644 "$REPO_ROOT/software/systemd/kirodesk-agent.service" /etc/systemd/system/kirodesk-agent.service
systemctl daemon-reload
systemctl enable --now kirodesk-api.service

cat <<EOF

Node installed. Next steps (details in the tutorial for your board):
  1. In the KiroDesk cockpit choose Boards > Add board and copy the code (KD-XXXX-XXXX).
  2. sudo -u $SVC_USER $INSTALL_DIR/.venv/bin/python $INSTALL_DIR/apps/board-agent/desk_agent.py \\
       --pair KD-XXXX-XXXX --cloud-url https://<your-cloud-origin> --env-file $CONF_DIR/agent.env
  3. sudo systemctl enable --now kirodesk-agent
  4. Sign in to Kiro from the cockpit (Board panel, Kiro account).
EOF
