# Tutorial: KiroDesk node on a Raspberry Pi

![Raspberry Pi](../images/raspberry-pi.svg)

A Raspberry Pi has no GPU that Ollama can use, so every turn runs on Kiro (`kiro_cli` mode) and the cockpit hides the Local engine.

## Requirements

| Item | Needed |
|---|---|
| Board | Raspberry Pi 4 or 5, 4 GB RAM or more (8 GB recommended) |
| Storage | 32 GB microSD or, better, an NVMe/USB SSD |
| OS | Raspberry Pi OS **64-bit**, Bookworm (Python 3.11, glibc 2.36). 32-bit images do not work. |
| Network | Ethernet or Wi-Fi with outbound HTTPS |
| Accounts | A KiroDesk account and a Kiro account |

## 1. Flash the OS

1. Install Raspberry Pi Imager on your PC.
2. Choose **Raspberry Pi OS Lite (64-bit)**.
3. In the settings (gear icon) set a hostname, a user, your Wi-Fi if needed, and enable **SSH**.
4. Write the card, put it in the Pi and power it on.

## 2. Log in and get the code

```bash
ssh <user>@<hostname>.local
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/altaga/KiroDesk.git
cd KiroDesk
```

## 3. Install the node

```bash
sudo ./software/install-node.sh
```

The script installs the packages, creates a `kirodesk` service user, installs `kiro-cli`, builds a Python virtual environment in `/opt/kiro-desk`, writes a random shared token into `/etc/kiro-desk/api.env` and `agent.env` (mode 600/640, never printed), and starts `kirodesk-api` on `127.0.0.1:8000`.

Add `--sandbox` if you want Kiro's bubblewrap sandbox for shell commands. Before setting `KIRO_SANDBOX=true`, run the check in [`docs/EDGE_SETUP.md`](../../docs/EDGE_SETUP.md#local-sandbox-on-ubuntu-2404) on your board.

## 4. Pair with the cloud

1. In the cockpit open **Boards, Add board**. Copy the code `KD-XXXX-XXXX` (valid 15 minutes).
2. On the Pi:

```bash
sudo -u kirodesk /opt/kiro-desk/.venv/bin/python /opt/kiro-desk/apps/board-agent/desk_agent.py \
  --pair KD-XXXX-XXXX --cloud-url https://<your-cloud-origin> \
  --name "my-pi" --env-file /etc/kiro-desk/agent.env
sudo systemctl enable --now kirodesk-agent
```

## 5. Sign in to Kiro

In the cockpit select the board and press **Sign in to Kiro**. **Sign in with Kiro** opens Kiro's own page; **Use AWS Builder ID or an organization** shows a code to confirm instead. The session is stored on the Pi, in `/var/lib/kiro-desk`.

## 6. Check it

```bash
systemctl is-active kirodesk-api kirodesk-agent
curl -fsS http://127.0.0.1:8000/health
journalctl -u kirodesk-agent -n 30 --no-pager
```

The board shows as online in the cockpit within a few seconds.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `SSLCertVerificationError` in the agent log after boot | The Pi has no real-time clock. Wait 1 to 2 minutes for NTP, the agent then connects by itself. Do not change TLS settings. |
| Installer says glibc is too old | You flashed a Buster or Bullseye image. Reflash Bookworm 64-bit. |
| Pairing code rejected | It expired or was already used. Make a new one. |
| Out-of-memory kills | Use a 4 GB board or more and add swap on an SSD, not on the microSD. |

## Update and remove

Update: `git pull`, then run `sudo ./software/install-node.sh` again (it keeps your secrets and pairing) and `sudo systemctl restart kirodesk-api kirodesk-agent`. Restarting drops runs in progress, so do it when the board is idle.

Remove: `sudo systemctl disable --now kirodesk-agent kirodesk-api`, then delete the board from the cockpit, then `sudo rm -rf /opt/kiro-desk /etc/kiro-desk /var/lib/kiro-desk`.
