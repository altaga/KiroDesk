import { handleAuthRoute } from "./auth";
import { handleBoardRoute, handlePairingClaim } from "./boards";
import { handleChatRoute } from "./chats";
import { sha256Hex, timingSafeEqual } from "./crypto";
import type { Env } from "./env";
import { corsHeaders, getRequestId, jsonError, jsonOk, requireOperator } from "./http";
import { DeviceRelay } from "./relay/DeviceRelay";

export { DeviceRelay };

interface DeviceRow {
  id: string;
  name: string;
  arch: string;
  token_hash: string;
  status: string;
  last_seen_at: string | null;
  created_at: string;
}

interface PairingRow {
  code: string;
  device_id: string;
  expires_at: string;
  claimed_at: string | null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const requestId = getRequestId(request);
    const cors = corsHeaders(request, env);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "X-Request-Id": requestId,
          ...cors,
        },
      });
    }

    if (url.pathname === "/health" && request.method === "GET") {
      return jsonOk(
        { status: "ok", service: "kiro-desk-cloud" },
        requestId,
        cors,
      );
    }

    if (url.pathname === "/v1/agent/connect" && request.method === "GET") {
      return handleAgentConnect(request, env, requestId);
    }

    if (url.pathname === "/v1/pairing/claim" && request.method === "POST") {
      return handlePairingClaim(request, env, requestId, cors);
    }

    // Protected operator routes follow Authenticate -> Authorize -> Validate
    const authError = requireOperator(request, env, requestId, cors);
    if (authError) {
      return authError;
    }

    const authResponse = await handleAuthRoute(request, env, url, requestId, cors);
    if (authResponse) {
      return authResponse;
    }

    const boardResponse = await handleBoardRoute(request, env, url, requestId, cors);
    if (boardResponse) {
      return boardResponse;
    }

    const chatResponse = await handleChatRoute(request, env, url, requestId, cors);
    if (chatResponse) {
      return chatResponse;
    }

    if (url.pathname === "/v1/devices" && request.method === "GET") {
      return handleListDevices(env, requestId, cors);
    }

    const proxyMatch = url.pathname.match(/^\/v1\/devices\/([A-Za-z0-9_-]{1,64})\/proxy(\/.*)?$/);
    if (proxyMatch) {
      const deviceId = proxyMatch[1];
      const subPath = proxyMatch[2] || "/health";
      return handleDeviceProxy(request, env, requestId, cors, deviceId, `${subPath}${url.search}`);
    }

    return jsonError("NOT_FOUND", "Endpoint not found.", requestId, 404, { headers: cors });
  },
};

async function handleAgentConnect(
  request: Request,
  env: Env,
  requestId: string,
): Promise<Response> {
  const token = request.headers.get("x-device-token")?.trim() ?? "";
  if (!token) {
    return jsonError("DEVICE_UNAUTHORIZED", "Missing X-Device-Token header.", requestId, 401);
  }

  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare("SELECT id, token_hash FROM devices WHERE token_hash = ?")
    .bind(tokenHash)
    .first<Pick<DeviceRow, "id" | "token_hash">>();

  if (!row || !timingSafeEqual(row.token_hash, tokenHash)) {
    return jsonError("DEVICE_UNAUTHORIZED", "Invalid device token.", requestId, 401);
  }

  await env.DB.prepare("UPDATE devices SET status = 'online', last_seen_at = datetime('now') WHERE id = ?")
    .bind(row.id)
    .run();

  const stub = env.DEVICE_RELAY.get(env.DEVICE_RELAY.idFromName(row.id));
  const relayUrl = new URL(request.url);
  relayUrl.pathname = "/connect";
  return stub.fetch(new Request(relayUrl.toString(), request));
}

async function handleListDevices(
  env: Env,
  requestId: string,
  cors: Record<string, string>,
): Promise<Response> {
  const result = await env.DB.prepare(
    "SELECT id, name, arch, status, last_seen_at, created_at FROM devices ORDER BY created_at DESC LIMIT 100",
  ).all<Omit<DeviceRow, "token_hash">>();

  return jsonOk({ devices: result.results ?? [] }, requestId, cors);
}

async function handleDeviceProxy(
  request: Request,
  env: Env,
  requestId: string,
  cors: Record<string, string>,
  deviceId: string,
  subPath: string,
): Promise<Response> {
  const device = await env.DB.prepare("SELECT id FROM devices WHERE id = ?")
    .bind(deviceId)
    .first<{ id: string }>();

  if (!device) {
    return jsonError("DEVICE_NOT_FOUND", "Target device was not found.", requestId, 404, {
      headers: cors,
    });
  }

  const forwardedHeaders: Record<string, string> = {
    "x-request-id": requestId,
  };
  const contentType = request.headers.get("content-type");
  if (contentType) {
    forwardedHeaders["content-type"] = contentType;
  }
  const accept = request.headers.get("accept");
  if (accept) {
    forwardedHeaders.accept = accept;
  }

  const bodyText =
    request.method === "GET" || request.method === "HEAD" ? "" : await request.text();

  const stub = env.DEVICE_RELAY.get(env.DEVICE_RELAY.idFromName(device.id));
  const relayRes = await stub.fetch("https://relay.internal/proxy", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Request-Id": requestId,
    },
    body: JSON.stringify({
      id: requestId,
      method: request.method,
      path: subPath,
      headers: forwardedHeaders,
      body: bodyText,
    }),
  });

  const mergedHeaders = new Headers(relayRes.headers);
  for (const [k, v] of Object.entries(cors)) {
    mergedHeaders.set(k, v);
  }
  return new Response(relayRes.body, {
    status: relayRes.status,
    headers: mergedHeaders,
  });
}
