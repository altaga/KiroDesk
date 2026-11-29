# Headless Edge Setup & Authentication Guide

This guide documents how to provision a headless Linux edge node (`x86_64` or `aarch64`), authenticate `kiro-cli`—including social OAuth over SSH when no monitor is attached—and connect the node permanently through the zero-inbound outbound relay.

---

## 1. Edge Node Prerequisites

- **OS & Architecture:** Linux `x86_64` or `aarch64` with `glibc >= 2.34`.
- **Python:** Python `3.11+` (`python3-venv` and `pip`).
- **Local LLM (zero-credit tier):** [Ollama](https://ollama.com/) running locally on `127.0.0.1:11434` with a lightweight model pulled (for example, `ollama pull qwen2.5:1.5b`).
- **Kiro CLI:**

```bash
curl -fsSL https://cli.kiro.dev/install | bash
export PATH="$HOME/.local/bin:$PATH"
kiro-cli --version
```

---

## 2. Authenticating `kiro-cli` on a Headless Linux Node

The KiroDesk edge API (`apps/api`) supports either `KIRO_API_KEY` or an authenticated `kiro-cli` user session (`kiro-cli whoami`). Choose the method matching your account type:

### Option A: `KIRO_API_KEY` (Headless / Pro Automation)

Set `KIRO_API_KEY` in `apps/api/.env` (`chmod 600`). The runner injects only `KIRO_API_KEY` into the sanitized child environment without exposing unrelated host secrets.

### Option B: Device Flow (Builder ID / IAM Identity Center)

```bash
kiro-cli login --use-device-flow --license free
```

Open the printed verification URL in any browser and confirm the one-time code.

### Option C: Social OAuth (`--social google` / `--social github`) Over SSH Without a Monitor

Social login relies on a local OAuth callback listener (`http://localhost:<PORT>`) spawned by `kiro-cli`. Inside an SSH session without a graphical browser (or when `SSH_*` variables force device flow), you can complete social login once from your workstation browser via a temporary SSH port-forward:

```mermaid
flowchart TB
  Step1["1. Edge node starts kiro-cli login --social google (listening on 127.0.0.1:PORT)"]
  Step2["2. Temporary wrapper prints app.kiro.dev/signin?...redirect_uri=http://localhost:PORT"]
  Step3["3. Workstation opens temporary tunnel: ssh -N -L PORT:127.0.0.1:PORT user@edge-host"]
  Step4["4. Sign in via workstation browser -> callback flows through tunnel to edge kiro-cli"]
  Step5["5. Session saved on edge node; close tunnel and remove temporary wrapper"]

  Step1 --> Step2 --> Step3 --> Step4 --> Step5
```

1. On the edge node, create a temporary `xdg-open` wrapper that prints the OAuth URL instead of trying to launch a headless browser, then run `kiro-cli login` with `SSH_*` cleared from the command environment:

```bash
mkdir -p /tmp/kiro_browser_capture
cat > /tmp/kiro_browser_capture/xdg-open <<'EOF'
#!/usr/bin/env sh
printf '%s\n' "$1" > /tmp/kiro_oauth_url.txt
exit 0
EOF
chmod +x /tmp/kiro_browser_capture/xdg-open

PATH="/tmp/kiro_browser_capture:$HOME/.local/bin:$PATH" \
BROWSER="/tmp/kiro_browser_capture/xdg-open" \
env -u SSH_CONNECTION -u SSH_CLIENT -u SSH_TTY \
  kiro-cli login --social google
```

2. In a second SSH terminal on the edge node, read the captured URL and inspect the `redirect_uri` port (`<PORT>`):

```bash
cat /tmp/kiro_oauth_url.txt
```

3. On your workstation, open a temporary local port-forward for `<PORT>`:

```bash
ssh -N -L <PORT>:127.0.0.1:<PORT> <user>@<edge-host>
```

4. Open the captured `https://app.kiro.dev/signin?...` URL in your workstation browser and sign in with your social account. Once redirected to `http://localhost:<PORT>`, `kiro-cli` saves the authenticated session on the edge node.
5. Verify authentication (`0` credits), terminate the temporary SSH tunnel, and clean up `/tmp/kiro_browser_capture`:

```bash
rm -rf /tmp/kiro_browser_capture /tmp/kiro_oauth_url.txt
kiro-cli whoami
```

---

## 3. Permanent Zero-Inbound Production Connection

After the one-time login above, **no SSH tunnel or open firewall ports are required**. The edge node runs two systemd services:

1. **Edge API (`kirodesk-api.service`):** FastAPI bound to `127.0.0.1:8000` reading `/opt/kiro-desk/apps/api/.env` (`chmod 600`), with optional `KIRODESK_NODE_NAME` for clean fleet display labels. Do not bind it to the LAN: the relay is the only way in. Set `KIRO_ENGINE_MODE=kiro_cli` to allow Kiro runs; a `local` board refuses them. The repository does not ship a unit file for this service; write one that runs `uvicorn app.main:app --host 127.0.0.1 --port 8000` from `apps/api`.
2. **Outbound Relay Agent (`kirodesk-agent.service`, unit file in `apps/board-agent/`):** `apps/board-agent/desk_agent.py` dials **out** over WebSocket to `wss://<worker-host>/v1/agent/connect` with its `DEVICE_TOKEN` (the cloud stores only a SHA-256 of it), forwarding only allowlisted `/health` and `/api/*` requests to `http://127.0.0.1:8000`. It reads `/etc/kiro-desk/agent.env` (`chmod 600`): `CLOUD_RELAY_URL`, `DEVICE_TOKEN`, `KIRODESK_OPERATOR_TOKEN` (the edge API's local token, different from the cloud's) and optional `LOCAL_API_URL`.

### Pairing a board

1. In the cockpit, an owner opens **Boards → Add board**, names it, and copies the one-time code (`KD-XXXX-XXXX`, valid 15 minutes).
2. On the board run `python3 apps/board-agent/desk_agent.py --pair KD-XXXX-XXXX --cloud-url https://<worker-host> [--name "Board name"] [--env-file /etc/kiro-desk/agent.env]`. It writes `CLOUD_RELAY_URL` and `DEVICE_TOKEN` to the env file.
3. Add `KIRODESK_OPERATOR_TOKEN` to the env file, then `sudo systemctl restart kirodesk-agent`.
4. Members only see boards an owner assigns to them under **Boards → Details → Access**.

### Security hooks on the board

`kiro_cli` runs are refused unless the workspace carries the KiroDesk guard hook (`.kiro/hooks/security-guard.json` and `guard.py`). Sync `.kiro` to the board with `scripts/sync-kiro-to-board.ps1`; the edge API copies the guard and audit hooks into every other project before each run.

```mermaid
flowchart TB
  Browser["Operator Browser"] --> Cockpit["apps/web (Next.js BFF /api/desk/*)"]
  Cockpit --> Worker["apps/cloud (Cloudflare Worker + D1 + DeviceRelay)"]
  Agent["kirodesk-agent.service (Outbound WSS)"] -->|"Dials out (zero open ports)"| Worker
  Agent --> API["kirodesk-api.service (127.0.0.1:8000)"]
  API -->|"Light turns (0 credits)"| Ollama["Local Ollama"]
  API -->|"Engineering turns"| CLI["Authenticated kiro-cli (--output-format stream-json)"]
```

## Workflows, hooks and optional hardening on a board

- **Workflows** run through Kiro itself. The repo ships `.kiro/settings/cli.json` with `chat.enableWorkflows` set to `true`. In the cockpit use **Details → Board → Workflows → Run**; recent runs are read back from Kiro over ACP (`kiro-cli acp`).
- **Workflow steps report with `send_message`.** A step's output is only captured when the step calls `send_message` with severity `success`; every recipe in `.kiro/workflows/` ends its prompts with that instruction. Reference earlier outputs as `{{steps.<id>.output}}` after a parallel block.
- **Board MCP path.** Use `scripts/sync-kiro-to-board.ps1` to copy `.kiro` to a board: it re-applies the absolute path for you. Agents and `.kiro/settings/mcp.json` use the relative path `apps/board-mcp/server.py`. Workflow step sessions do not start in the project root, so on the board replace it with the absolute path (for example `sed -i 's#"apps/board-mcp/server.py"#"/home/<user>/kirodesk/apps/board-mcp/server.py"#' .kiro/agents/kd-board-ops.json .kiro/settings/mcp.json`).
- **Hooks** (`.kiro/hooks/`) need `python3` on the board. They block dangerous shell commands and protected writes, and keep an audit trail in `.kiro/audit/tools.jsonl`.
- **Optional:** set `KIRO_SANDBOX=true` (needs `bwrap`) and `KIRO_REQUIRE_MCP_STARTUP=true` in the API environment to run shell commands inside Kiro's sandbox and fail fast when an MCP server does not start.
- The API reads kiro-cli output lines up to 8 MiB; workflow runs emit single lines far larger than the 64 KiB asyncio default.

### Local sandbox on Ubuntu 24.04

`KIRO_SANDBOX=true` makes every run fail closed when Kiro cannot start its sandbox. On Ubuntu 23.10+ and 24.04, AppArmor blocks unprivileged user namespaces, so `bwrap` cannot start and every run would fail. Allow only `bwrap` (narrower than changing the global sysctl) with this profile, then reload AppArmor, as an administrator of the board:

```
# /etc/apparmor.d/bwrap
abi <abi/4.0>,
include <tunables/global>
profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/bwrap>
}
```

```bash
sudo apparmor_parser -r /etc/apparmor.d/bwrap
```

Then test with `kiro-cli chat --v3 --no-interactive --sandbox --trust-tools=execute_bash -- "Run: echo ok"` before setting `KIRO_SANDBOX=true`. KiroDesk does not change AppArmor or sysctl settings itself.

### Workflow notes

- `spec-to-delivery` returns its spec and task list as text in the chat; it never writes files, so the headless run needs no write permission.
- A workflow that must edit files needs an operator-approved `write_paths` rule on its agent; the default trust list for workflow runs has no write or shell tool.

### Sandbox: verified on a board

After `scripts/enable-board-sandbox.sh` (run by the board administrator) and `KIRO_SANDBOX=true` in `apps/api/.env`, these were verified through the cockpit: a chat that uses the board tools, a full `board-health-review` workflow, and a direct sandboxed shell command. Shell commands run with the sandbox's default network policy (blocked unless allowed); MCP servers are not sandboxed unless `mcpSandboxing` is set in `sandbox.json`.
