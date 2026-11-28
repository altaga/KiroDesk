FROM python:3.12-slim

WORKDIR /workspace

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/workspace/apps/api \
    KIRO_ENGINE_MODE=local \
    KIRO_WORKSPACE_ROOT=/workspace

COPY apps/api/requirements.txt /tmp/api-requirements.txt
COPY apps/board-agent/requirements.txt /tmp/agent-requirements.txt

RUN pip install --no-cache-dir -r /tmp/api-requirements.txt -r /tmp/agent-requirements.txt \
    && rm -f /tmp/api-requirements.txt /tmp/agent-requirements.txt

COPY .kiro /workspace/.kiro
COPY apps/api/app /workspace/apps/api/app
COPY apps/board-agent /workspace/apps/board-agent
COPY apps/board-emu/entrypoint.sh /usr/local/bin/kirodesk-entrypoint.sh

RUN chmod +x /usr/local/bin/kirodesk-entrypoint.sh

EXPOSE 8000

ENTRYPOINT ["/usr/local/bin/kirodesk-entrypoint.sh"]
