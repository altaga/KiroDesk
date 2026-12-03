# Build your own KiroDesk node at home

Anyone can run their own KiroDesk node. Pick your hardware, follow its tutorial, and your code, specs and keys stay on a machine you own. The node dials out to the relay, so you open no port on your router.

| Your hardware | Image | Tutorial |
|---|---|---|
| ![Jetson](images/jetson.svg) | NVIDIA Jetson (Orin Nano or newer, JetPack 6) | [jetson/TUTORIAL.md](jetson/TUTORIAL.md) |
| ![Raspberry Pi](images/raspberry-pi.svg) | Raspberry Pi 4 or 5, 64-bit Raspberry Pi OS | [raspberry-pi/TUTORIAL.md](raspberry-pi/TUTORIAL.md) |
| ![Docker container](images/docker-container.svg) | Any PC or VM with Docker | [docker/TUTORIAL.md](docker/TUTORIAL.md) |

## What "image" means here

- **Docker:** a real container image, built from [`apps/board-node/Dockerfile`](../apps/board-node/Dockerfile) with one command. No registry copy is published yet.
- **Jetson and Raspberry Pi:** you flash the vendor's stock OS, then run [`install-node.sh`](install-node.sh). It turns that OS into a node. We do not ship a pre-built, flashable `.img`, because the OS images are several GB and each carries vendor licences.

The installer has passed a syntax check but has not yet been run on a physical Raspberry Pi or Jetson. On x86_64, the Docker route builds the same node image the hosted evaluation node runs.

## What is in this folder

| Path | Purpose |
|---|---|
| `install-node.sh` | One-shot installer for aarch64 boards (Pi, Jetson) |
| `systemd/` | `kirodesk-api.service` and `kirodesk-agent.service` that the installer enables |
| `images/` | Illustrations used by these tutorials |
| `jetson/`, `raspberry-pi/`, `docker/` | One tutorial per platform |

## What stays on your node, and what does not

Code, specs, keys and `.kiro/` stay on the node. Chat history, accounts and board membership live in the Cloud DB of whoever runs the KiroDesk cloud you pair with. In Kiro mode, prompts and the files Kiro reads go to Kiro's models, and your own Kiro account pays for them. Chat history is not stored on the board yet.

## Before you start

1. A KiroDesk cloud to pair with (the hosted one, or your own from `apps/cloud`) and an account on it.
2. A Kiro account (free tier works) to sign in to from the cockpit.
3. A network connection that allows outbound HTTPS and WebSocket.
