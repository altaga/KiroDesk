# KiroDesk node container

One container = one independent board: edge API, outbound relay agent, `kiro-cli`, `bubblewrap`
(Kiro sandbox) and headless Chromium (App preview). No Ollama, nothing published on the host.

On-board inference follows `KIRODESK_LOCAL_INFERENCE`: `auto` (default) enables it only when the
host exposes a GPU, so a CPU-only VM runs every turn on Kiro and the cockpit hides the Local engine.

```powershell
cp .env.example .env     # fill KIRODESK_OPERATOR_TOKEN, PAIRING_CODE, CLOUD_URL
docker compose up -d --build
docker compose logs -f
```

- Kiro login: no API key. Once the board is online, select it in the cockpit and press **Sign in to Kiro**
  (Kiro's own page, or a code for AWS Builder ID or an organization). The session lives in `/data/home`
  on the volume and survives restarts and upgrades.
- Pair once: in the cockpit choose "Add board", copy the code into `PAIRING_CODE`. The device token is
  saved on the `kirodesk-data` volume; afterwards `PAIRING_CODE` can be removed.
- State (database, projects, audit trail, Kiro login) lives in the volume at `/data`.
- `KIRO_SANDBOX=true` needs the `security_opt` lines already present in the compose file.
- Memory: about 3 GB limit; give the VM at least 2 vCPU and 4 GB RAM, 20 GB disk.
