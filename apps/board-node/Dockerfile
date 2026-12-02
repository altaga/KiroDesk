# KiroDesk independent node: API + relay agent + kiro-cli + sandbox + app preview.
# No Ollama: on-board inference is off unless the host exposes a GPU (see KIRODESK_LOCAL_INFERENCE).
# Build from the repository root:  docker build -f apps/board-node/Dockerfile -t kirodesk-node .
FROM python:3.12-slim-bookworm

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl git tini bubblewrap unzip procps \
    && rm -rf /var/lib/apt/lists/*

# kiro-cli (global install into /usr/local/bin).
RUN curl -fsSL https://cli.kiro.dev/install | bash \
    && (command -v kiro-cli || ls -la /root/.local/bin) \
    && if [ ! -x /usr/local/bin/kiro-cli ] && [ -d /root/.local/bin ]; then cp -a /root/.local/bin/kiro-cli* /usr/local/bin/; fi \
    && kiro-cli --version

COPY apps/api/requirements.txt /tmp/api-requirements.txt
COPY apps/board-agent/requirements.txt /tmp/agent-requirements.txt
COPY apps/board-node/requirements.txt /tmp/node-requirements.txt
RUN pip install --no-cache-dir -r /tmp/api-requirements.txt -r /tmp/agent-requirements.txt -r /tmp/node-requirements.txt \
    && playwright install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/* /tmp/*-requirements.txt

RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin kirodesk \
    && mkdir -p /workspace /data \
    && chown kirodesk:kirodesk /workspace /data

COPY --chown=kirodesk:kirodesk .kiro /workspace/.kiro
# The project itself, so Kiro can read and explain it with its read-only tools.
COPY --chown=kirodesk:kirodesk README.md LICENSE AGENTS.md package.json /workspace/
COPY --chown=kirodesk:kirodesk docs /workspace/docs
COPY --chown=kirodesk:kirodesk apps /workspace/apps
COPY --chown=kirodesk:kirodesk apps/api/app /opt/kirodesk/api/app
COPY --chown=kirodesk:kirodesk apps/board-agent /opt/kirodesk/board-agent
COPY --chown=kirodesk:kirodesk apps/board-node/entrypoint.sh /usr/local/bin/kirodesk-entrypoint.sh
RUN chmod 0755 /usr/local/bin/kirodesk-entrypoint.sh

ENV PYTHONPATH=/opt/kirodesk/api \
    HOME=/data/home \
    KIRO_ENGINE_MODE=kiro_cli \
    KIRODESK_LOCAL_INFERENCE=auto \
    KIRO_WORKSPACE_ROOT=/workspace \
    KIRODESK_PROJECTS_ROOT=/data/projects \
    KIRODESK_DB_PATH=/data/kirodesk.db \
    DESK_ENV_FILE=/data/agent.env \
    LOCAL_API_URL=http://127.0.0.1:8000

USER kirodesk
WORKDIR /workspace
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8000/health || curl -fsS -o /dev/null http://127.0.0.1:8000/docs || exit 1

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/kirodesk-entrypoint.sh"]
