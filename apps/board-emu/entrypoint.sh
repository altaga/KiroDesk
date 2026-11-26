#!/usr/bin/env sh
set -eu

uvicorn app.main:app --app-dir /workspace/apps/api --host 0.0.0.0 --port 8000 &
API_PID=$!

AGENT_PID=""
if [ -n "${CLOUD_RELAY_URL:-}" ] && [ -n "${DEVICE_TOKEN:-}" ]; then
  python /workspace/apps/board-agent/desk_agent.py &
  AGENT_PID=$!
fi

cleanup() {
  if [ -n "$AGENT_PID" ]; then
    kill "$AGENT_PID" 2>/dev/null || true
  fi
  kill "$API_PID" 2>/dev/null || true
}

trap cleanup INT TERM
wait "$API_PID"
