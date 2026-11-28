# Requirements — Outbound Relay, Board Agent, and Node Emulator

## Overview

This specification defines the zero-inbound-port connectivity architecture for KiroDesk: an outbound WebSocket daemon (`apps/board-agent`), a Cloudflare Worker control plane with D1 and Durable Object relay (`apps/cloud`), and a reproducible Docker `x86_64` node emulator (`apps/board-emu`).

## Requirements

### Requirement 1: Outbound-Only Board Agent (`apps/board-agent`)
**User Story:** As an operator, I want edge nodes behind NAT or home firewalls to stay reachable without opening inbound ports by dialing out over WebSocket.

#### Acceptance Criteria
1. WHEN `desk_agent.py` initializes, THE SYSTEM SHALL validate `LOCAL_API_URL` and reject any non-loopback host (allowing strictly `127.0.0.1`, `localhost`, or `::1`).
2. WHEN the agent receives a proxy request frame `{ id, method, path, headers, body }`, THE SYSTEM SHALL allow strictly `/health` or `/api/*` paths without traversal segments (`..`) or scheme injection, returning a `403` frame on disallowed targets.
3. WHEN forwarding a validated frame to the local edge API, THE SYSTEM SHALL inject the local operator token server-side and return `{ id, status, headers, body }`.
4. WHEN the WebSocket connection drops, THE SYSTEM SHALL reconnect automatically using bounded exponential backoff (`1s` to `30s`).

### Requirement 2: Cloud Control Plane & Durable Object Relay (`apps/cloud`)
**User Story:** As an operator, I want a Cloudflare Worker control plane that stores only hashed device tokens, exposes pairing and device listing, and relays requests through an active Durable Object socket.

#### Acceptance Criteria
1. WHEN storing or verifying a `device_token`, THE SYSTEM SHALL hash tokens with SHA-256 (`token_hash`) in D1 and compare hashes in constant time without persisting plaintext device tokens.
2. WHEN an agent connects on `GET /v1/agent/connect`, THE SYSTEM SHALL verify `X-Device-Token` against D1 and forward the WebSocket upgrade to the device's `DeviceRelay` Durable Object.
3. WHEN an operator calls `ALL /v1/devices/:id/proxy/*`, THE SYSTEM SHALL enforce bearer operator auth (`401` on missing/invalid credentials) and forward the request through `DeviceRelay`.
4. WHEN a device has no active agent socket or fails to respond within 30 seconds, THE SYSTEM SHALL fail closed with `503` (`DEVICE_OFFLINE`) or `504` (`DEVICE_TIMEOUT`).
5. WHEN emitting CORS headers, THE SYSTEM SHALL allow only explicitly configured exact origins with `Vary: Origin` and never emit wildcard `*` with credentials.

### Requirement 3: Reproducible Node Emulator (`apps/board-emu`)
**User Story:** As a developer or judge, I want a Dockerized `x86_64` node emulator running the edge API and outbound agent so the architecture can be verified locally without physical hardware.

#### Acceptance Criteria
1. WHEN starting `apps/board-emu` with Docker Compose, THE SYSTEM SHALL boot `apps/api` in `KIRO_ENGINE_MODE=local` on port `8000` and optionally launch `desk_agent.py` when `CLOUD_RELAY_URL` and `DEVICE_TOKEN` are provided.
