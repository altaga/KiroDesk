#!/usr/bin/env bash
# Starts the edge API (loopback only) and the outbound relay agent; exits if either dies so the
# container restart policy brings both back.
set -euo pipefail

: "${KIRODESK_OPERATOR_TOKEN:?Set KIRODESK_OPERATOR_TOKEN (any long random string; the agent and API share it).}"

mkdir -p "$HOME" /data/projects /data/audit
chmod 700 "$HOME" || true
# The audit trail lives on the volume so it survives image upgrades.
rm -rf /workspace/.kiro/audit
ln -s /data/audit /workspace/.kiro/audit

# First start: redeem the pairing code from the cockpit ("Add board") and keep the token on the volume.
if [ ! -s "$DESK_ENV_FILE" ] || ! grep -q '^DEVICE_TOKEN=' "$DESK_ENV_FILE"; then
  if [ -n "${PAIRING_CODE:-}" ] && [ -n "${CLOUD_URL:-}" ]; then
    python /opt/kirodesk/board-agent/desk_agent.py --pair "$PAIRING_CODE" --cloud-url "$CLOUD_URL" \
      ${BOARD_NAME:+--name "$BOARD_NAME"} --env-file "$DESK_ENV_FILE"
  else
    echo "Not paired yet: set PAIRING_CODE and CLOUD_URL once (see apps/board-node/README.md)." >&2
  fi
fi
if [ -s "$DESK_ENV_FILE" ]; then
  set -a; . "$DESK_ENV_FILE"; set +a
fi

uvicorn app.main:app --app-dir /opt/kirodesk/api --host 127.0.0.1 --port 8000 &
API_PID=$!

for _ in $(seq 1 60); do
  curl -fsS -o /dev/null http://127.0.0.1:8000/docs 2>/dev/null && break
  sleep 1
done

python /opt/kirodesk/board-agent/desk_agent.py &
AGENT_PID=$!

trap 'kill "$API_PID" "$AGENT_PID" 2>/dev/null || true' INT TERM
wait -n "$API_PID" "$AGENT_PID"
code=$?
kill "$API_PID" "$AGENT_PID" 2>/dev/null || true
exit "$code"
