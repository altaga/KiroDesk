# Tutorial: KiroDesk node on an NVIDIA Jetson

![Jetson](../images/jetson.svg)

A Jetson can run Ollama on its GPU, so it can answer light turns locally at no credit cost, and use Kiro for engineering turns.

## Which Jetson works

| Board | JetPack | Ubuntu | glibc | Works? |
|---|---|---|---|---|
| Jetson Orin Nano, Orin NX, AGX Orin | 6.x | 22.04 | 2.35 | Yes |
| Jetson Nano (2019, 4 GB) | 4.6 | 18.04 | 2.27 | **No.** `kiro-cli` needs glibc 2.34 or newer, and NVIDIA ended JetPack updates for this board at Ubuntu 18.04. |

If you only own the original Nano, use the [Raspberry Pi](../raspberry-pi/TUTORIAL.md) or [Docker](../docker/TUTORIAL.md) route instead. `install-node.sh` detects the old glibc and stops before changing anything else.

## Requirements

- Jetson Orin Nano (8 GB recommended) with a 64 GB or larger NVMe or SD card.
- JetPack 6 flashed with NVIDIA SDK Manager or the official SD card image.
- Outbound HTTPS and WebSocket. A KiroDesk account and a Kiro account.

## 1. Flash JetPack 6

Follow NVIDIA's guide for your kit, finish the first-boot wizard, then enable SSH and update:

```bash
sudo apt-get update && sudo apt-get upgrade -y
```

## 2. Get the code

```bash
sudo apt-get install -y git
git clone https://github.com/altaga/KiroDesk.git
cd KiroDesk
```

## 3. Install the node

```bash
sudo ./software/install-node.sh --ollama
```

- Ubuntu 22.04 ships Python 3.10, so the script adds the `deadsnakes` archive and installs Python 3.11.
- `--ollama` installs Ollama, pulls `qwen2.5:1.5b` and sets `KIRODESK_LOCAL_INFERENCE=on`. Leave the flag out for a Kiro-only node.
- `--sandbox` adds bubblewrap. On Ubuntu 22.04 you may need the AppArmor profile in [`docs/EDGE_SETUP.md`](../../docs/EDGE_SETUP.md#local-sandbox-on-ubuntu-2404) before setting `KIRO_SANDBOX=true`; test with the command given there first.

## 4. Pair with the cloud

1. In the cockpit open **Boards, Add board** and copy `KD-XXXX-XXXX` (valid 15 minutes).
2. On the Jetson:

```bash
sudo -u kirodesk /opt/kiro-desk/.venv/bin/python /opt/kiro-desk/apps/board-agent/desk_agent.py \
  --pair KD-XXXX-XXXX --cloud-url https://<your-cloud-origin> \
  --name "my-jetson" --env-file /etc/kiro-desk/agent.env
sudo systemctl enable --now kirodesk-agent
```

## 5. Sign in to Kiro

In the cockpit select the board and press **Sign in to Kiro**. **Sign in with Kiro** opens Kiro's own page; **Use AWS Builder ID or an organization** shows a code to confirm instead. The session stays in `/var/lib/kiro-desk`.

## 6. Check it

```bash
systemctl is-active kirodesk-api kirodesk-agent
curl -fsS http://127.0.0.1:8000/health
ollama list
journalctl -u kirodesk-agent -n 30 --no-pager
```

In the composer, **Local** now appears next to **Kiro** and **Auto**.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `SSLCertVerificationError` after a reboot | The clock starts in 1969 until NTP syncs, 1 to 2 minutes. The agent then connects by itself. Do not change TLS settings. |
| Installer stops on glibc | You have a JetPack 4 board. See the table above. |
| The cockpit hides Local | Ollama is not running or `KIRODESK_LOCAL_INFERENCE` is `off`. Run `systemctl status ollama` and check `/etc/kiro-desk/api.env`. |
| Slow local answers | Use a smaller model, and keep the board in a high power mode (`sudo nvpmodel -q`). |

## Update and remove

Update: `git pull`, rerun `sudo ./software/install-node.sh --ollama` (secrets and pairing are kept), then restart both services when the board is idle.

Remove: `sudo systemctl disable --now kirodesk-agent kirodesk-api`, delete the board in the cockpit, then `sudo rm -rf /opt/kiro-desk /etc/kiro-desk /var/lib/kiro-desk`.
