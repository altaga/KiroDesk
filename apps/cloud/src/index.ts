import { handleAuthRoute } from "./auth";
import { handleBoardRoute, handlePairingClaim, handlePairPoll, handlePairStart } from "./boards";
import { handleChatRoute } from "./chats";
import { sha256Hex, timingSafeEqual } from "./crypto";
import type { Env } from "./env";
import { corsHeaders, getRequestId, jsonError, jsonOk, requireOperator } from "./http";
import { DeviceRelay } from "./relay/DeviceRelay";
import { type Actor, canUseBoard, resolveActor } from "./session";

export { DeviceRelay };

interface DeviceRow {
  id: string;
  token_hash: string;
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

    try {
      if (url.pathname === "/health" && request.method === "GET") {
        return jsonOk({ status: "ok", service: "kiro-desk-cloud" }, requestId, cors);
      }

      if (url.pathname === "/v1/agent/connect" && request.method === "GET") {
        return await handleAgentConnect(request, env, requestId);
      }

      if (url.pathname === "/v1/pairing/claim" && request.method === "POST") {
        return await handlePairingClaim(request, env, requestId, cors);
      }

      // Board-initiated pairing for USB onboarding: called by the unpaired board itself.
      if (url.pathname === "/v1/pair/start" && request.method === "POST") {
        return await handlePairStart(request, env, requestId, cors);
      }
      if (url.pathname === "/v1/pair/poll" && request.method === "POST") {
        return await handlePairPoll(request, env, requestId, cors);
      }

      // Protected routes: authenticate the BFF (service token), then identify the account from
      // its session. Handlers authorise against that account and only then validate the body.
      const authError = requireOperator(request, env, requestId, cors);
      if (authError) {
        return authError;
      }
      const actor = await resolveActor(request, env);

      const authResponse = await handleAuthRoute(request, env, url, requestId, cors, actor);
      if (authResponse) {
        return authResponse;
      }

      const boardResponse = await handleBoardRoute(request, env, url, requestId, cors, actor);
      if (boardResponse) {
        return boardResponse;
      }

      const chatResponse = await handleChatRoute(request, env, url, requestId, cors, actor);
      if (chatResponse) {
        return chatResponse;
      }

      const proxyMatch = url.pathname.match(/^\/v1\/devices\/([A-Za-z0-9_-]{1,64})\/proxy(\/.*)?$/);
      if (proxyMatch) {
        const deviceId = proxyMatch[1];
        const subPath = proxyMatch[2] || "/health";
        return await handleDeviceProxy(request, env, requestId, cors, actor, deviceId, `${subPath}${url.search}`);
      }

      return jsonError("NOT_FOUND", "Endpoint not found.", requestId, 404, { headers: cors });
    } catch {
      // Fail closed with the standard envelope; never leak internals.
      return jsonError("INTERNAL_ERROR", "The request could not be completed.", requestId, 500, { headers: cors });
    }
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
    .first<DeviceRow>();

  if (!row || !timingSafeEqual(row.token_hash, tokenHash)) {
    // Only a token whose board an owner removed gets BOARD_REMOVED, the one answer that makes a
    // board sign out of Kiro and return to setup mode. Every other unknown token stays a plain 401.
    const revoked = await env.DB.prepare("SELECT token_hash FROM revoked_devices WHERE token_hash = ?")
      .bind(tokenHash)
      .first<{ token_hash: string }>();
    if (revoked && timingSafeEqual(revoked.token_hash, tokenHash)) {
      return jsonError("BOARD_REMOVED", "The owner removed this board from KiroDesk.", requestId, 410, {
        headers: { "X-KD-Board-Removed": "1" },
      });
    }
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

async function handleDeviceProxy(
  request: Request,
  env: Env,
  requestId: string,
  cors: Record<string, string>,
  actor: Actor | null,
  deviceId: string,
  subPath: string,
): Promise<Response> {
  if (!actor) {
    return jsonError("UNAUTHORIZED", "Sign in to continue.", requestId, 401, { headers: cors });
  }
  // A board the caller may not use is indistinguishable from one that does not exist.
  if (!(await canUseBoard(env, actor, deviceId))) {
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

  const stub = env.DEVICE_RELAY.get(env.DEVICE_RELAY.idFromName(deviceId));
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
