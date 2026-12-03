# Tutorial: KiroDesk node in a Docker container

![Docker container](../images/docker-container.svg)

One container is one independent board: edge API, relay agent, `kiro-cli`, the Kiro sandbox and a headless browser for App preview. Nothing is published on the host. The files live in [`apps/board-node`](../../apps/board-node).

The container has no Ollama. Unless the host exposes a GPU (`KIRODESK_LOCAL_INFERENCE=auto`), every turn runs on Kiro and the cockpit hides the Local engine.

## Requirements

- Docker Engine or Docker Desktop with Compose v2, on x86_64 or aarch64.
- 2 vCPU, 4 GB RAM and 20 GB disk for the container (it is limited to 3 GB RAM).
- A KiroDesk account and a Kiro account.

## 1. Get the code

```bash
git clone https://github.com/altaga/KiroDesk.git
cd KiroDesk/apps/board-node
```

## 2. Configure

```bash
cp .env.example .env
```

Edit `.env`:

| Variable | Value |
|---|---|
| `KIRODESK_OPERATOR_TOKEN` | A long random string. Generate it with `openssl rand -base64 36`. The API and the agent inside the container share it. |
| `CLOUD_URL` | The origin of the KiroDesk cloud you pair with |
| `PAIRING_CODE` | The code from **Boards, Add board** (`KD-XXXX-XXXX`, valid 15 minutes) |
| `BOARD_NAME` | A label for the fleet list |
| `KIRO_SANDBOX` | `true` to run shell commands in bubblewrap, `false` by default |

`.env` is git-ignored. Never commit it.

## 3. Build and start

```bash
docker compose up -d --build
docker compose logs -f
```

The first build takes several minutes (it installs Chromium). On first start the entrypoint redeems the pairing code and stores the device token on the `kirodesk-data` volume. After that you can delete `PAIRING_CODE` from `.env`.

You can also build the image alone, from the repository root:

```bash
docker build -f apps/board-node/Dockerfile -t kirodesk-node .
```

## 4. Sign in to Kiro

In the cockpit select the board and press **Sign in to Kiro**. **Sign in with Kiro** opens Kiro's own page; **Use AWS Builder ID or an organization** shows a code to confirm instead. The session lives in `/data/home` on the volume and survives restarts and upgrades.

## 5. Check it

```bash
docker compose ps
docker exec kirodesk-node curl -fsS http://127.0.0.1:8000/health
```

The board appears online in the cockpit.

## Where your data is

Everything the node keeps (database, projects, audit trail, Kiro login) is in the `kirodesk-data` volume mounted at `/data`. Back it up before you remove it:

```bash
docker run --rm -v kirodesk-data:/data -v "$PWD":/backup alpine tar czf /backup/kirodesk-data.tgz -C /data .
```

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `Set KIRODESK_OPERATOR_TOKEN` and the container exits | The variable is empty in `.env`. |
| `Not paired yet` in the logs | `PAIRING_CODE` or `CLOUD_URL` is empty, or the code expired. Make a new code, set both, run `docker compose up -d`. |
| `Kiro did not start the Google or GitHub sign-in` (seen with Docker Desktop on Windows) | Choose **Use AWS Builder ID or an organization**. |
| Runs fail with the sandbox on | The host blocks user namespaces. Set `KIRO_SANDBOX=false` or allow `bwrap` on the host. |
| Container killed | It hit the 3 GB limit. Give Docker more memory and raise `mem_limit` in `docker-compose.yml`. |

## Update and remove

Update: `git pull`, then `docker compose up -d --build`. The volume keeps your pairing and login. Do it when no run is active.

Remove: delete the board in the cockpit, `docker compose down`, and only if you want to erase the data, `docker volume rm kirodesk-data`.
