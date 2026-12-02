import "server-only";

import { NextRequest, NextResponse } from "next/server";

import { scopeSessionId, sessionPrefix, tokenFromRequest, userFromToken } from "@/lib/auth";
import { meterRunStream, recordUsage } from "@/lib/meter";

const ALLOWED_UPSTREAM_PATTERNS: RegExp[] = [
  /^\/health$/,
  /^\/api\/kiro\/status$/,
  /^\/api\/kiro\/auth$/,
  /^\/api\/kiro\/auth\/login$/,
  /^\/api\/kiro\/auth\/login\/cancel$/,
  /^\/api\/kiro\/auth\/login\/callback$/,
  /^\/api\/kiro\/auth\/logout$/,
  /^\/api\/kiro\/auth\/usage$/,
  /^\/api\/kiro\/capabilities$/,
  /^\/api\/kiro\/mcp\/catalog$/,
  /^\/api\/kiro\/projects$/,
  /^\/api\/kiro\/agents\/[A-Za-z0-9_-]{1,64}$/,
  /^\/api\/kiro\/workspace$/,
  /^\/api\/kiro\/workspace\/file$/,
  /^\/api\/kiro\/runs\/stream$/,
  /^\/api\/kiro\/assets\/(steering|skill|hook|workflow)\/[a-z0-9][a-z0-9-]{1,39}$/,
  /^\/api\/kiro\/memory$/,
  /^\/api\/kiro\/memory\/mode$/,
  /^\/api\/kiro\/memory\/[A-Za-z0-9_.:-]{1,120}$/,
  /^\/api\/kiro\/mcp\/servers$/,
  /^\/api\/kiro\/mcp\/servers\/[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/,
  /^\/api\/kiro\/workflows\/runs$/,
  /^\/api\/kiro\/workflows\/runs\/wf_[a-f0-9]{8,32}$/,
  /^\/api\/router\/decide$/,
  /^\/api\/approvals$/,
  /^\/api\/approvals\/[A-Za-z0-9_-]{1,64}\/decision$/,
  /^\/api\/edge\/metrics$/,
  /^\/api\/edge\/files$/,
  /^\/api\/edge\/file$/,
  /^\/api\/edge\/fs\/(file|mkdir|move|delete|download)$/,
  /^\/api\/edge\/fs\/upload\/start$/,
  /^\/api\/edge\/fs\/upload\/[a-f0-9]{32}(\/complete)?$/,
  /^\/api\/edge\/preview$/,
];

const MAX_BFF_BODY_BYTES = 262_144;
const UPSTREAM_TIMEOUT_MS = 90_000;
const RUN_STREAM_TIMEOUT_MS = 15 * 60_000; // streamed Kiro runs can last minutes

const BLOCKED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.goog",
]);

export function jsonBffError(code: string, message: string, status: number): NextResponse {
  return NextResponse.json(
    {
      ok: false,
      error: {
        code,
        message,
        field: null,
        retryable: status >= 500,
      },
      meta: { request_id: crypto.randomUUID().replace(/-/g, "") },
    },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

function resolveBaseOrigin(): URL {
  const raw = (process.env.KIRODESK_API_URL || "http://127.0.0.1:8000").trim();
  const parsed = new URL(raw);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Unsupported KIRODESK_API_URL scheme.");
  }
  const hostname = parsed.hostname.toLowerCase();
  if (BLOCKED_METADATA_HOSTS.has(hostname) || hostname.startsWith("169.254.")) {
    throw new Error("Blocked metadata destination in KIRODESK_API_URL.");
  }
  return parsed;
}

function resolveAuthOrigin(): URL {
  const parsed = new URL((process.env.KIRODESK_AUTH_URL ?? "").trim());
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Unsupported KIRODESK_AUTH_URL scheme.");
  }
  const hostname = parsed.hostname.toLowerCase();
  if (BLOCKED_METADATA_HOSTS.has(hostname) || hostname.startsWith("169.254.")) {
    throw new Error("Blocked metadata destination in KIRODESK_AUTH_URL.");
  }
  return parsed;
}

export type BoardReset =
  | { state: "reset"; apiKeyConfigured: boolean }
  | { state: "offline" }
  | { state: "not_found" }
  | { state: "failed"; message: string };

// A board that lost its network can still look connected to the relay (half-open socket), and the
// relay waits up to 90 s for an answer. Give up much sooner and treat it as offline instead.
const RESET_TIMEOUT_MS = 15_000;

/**
 * Ask a board, through the relay, to sign out of Kiro and forget its pairing. The relay checks
 * that the signed-in account may use the board. This path is not exposed through the generic proxy.
 */
export async function resetBoard(boardId: string, sessionToken: string): Promise<BoardReset> {
  const token = process.env.KIRODESK_OPERATOR_TOKEN?.trim() || "";
  if (!token) return { state: "failed", message: "Server-side operator token is not configured." };
  let url: URL;
  try {
    url = new URL(`/v1/devices/${boardId}/proxy/api/kiro/auth/factory-reset`, resolveAuthOrigin().origin);
  } catch {
    return { state: "failed", message: "Configured upstream API URL is invalid." };
  }
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "x-kd-session": sessionToken,
        "content-type": "application/json",
        "x-request-id": crypto.randomUUID().replace(/-/g, ""),
      },
      body: JSON.stringify({ confirm: "RESET" }),
      cache: "no-store",
      signal: AbortSignal.timeout(RESET_TIMEOUT_MS),
    });
  } catch {
    // No answer in time or no connection: the board is unreachable, which is the offline case.
    return { state: "offline" };
  }
  const json = (await res.json().catch(() => null)) as
    | { ok?: boolean; data?: { api_key_configured?: boolean }; error?: { code?: string; message?: string } }
    | null;
  if (res.status === 200 && json?.ok) return { state: "reset", apiKeyConfigured: Boolean(json.data?.api_key_configured) };
  if (res.status === 404 && json?.error?.code === "DEVICE_NOT_FOUND") return { state: "not_found" };
  if (json?.error?.code === "DEVICE_OFFLINE" || json?.error?.code === "DEVICE_TIMEOUT") return { state: "offline" };
  if (res.status === 404) {
    return { state: "failed", message: "This board runs an older KiroDesk version that cannot reset itself. Update it, then remove it." };
  }
  if (res.status === 503 || res.status === 504) return { state: "offline" };
  return { state: "failed", message: json?.error?.message ?? "The board could not be reset. Nothing was removed." };
}

export function resolveUpstreamPath(segments: string[]): string | null {
  if (!segments.length) {
    return null;
  }
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || segment.includes("\\")) {
      return null;
    }
  }
  const candidate = segments.length === 1 && segments[0] === "health"
    ? "/health"
    : `/api/${segments.join("/")}`;

  const allowed = ALLOWED_UPSTREAM_PATTERNS.some((pattern) => pattern.test(candidate));
  return allowed ? candidate : null;
}

export function validateCsrfBoundary(request: NextRequest): NextResponse | null {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return null;
  }

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite === "cross-site") {
    return jsonBffError("CSRF_CROSS_SITE", "Cross-site mutating requests are denied.", 403);
  }

  const expectedOrigin = process.env.APP_ORIGIN?.trim() || request.nextUrl.origin;
  const origin = request.headers.get("origin");
  if (origin && origin !== expectedOrigin) {
    return jsonBffError("CSRF_ORIGIN_MISMATCH", "Origin header mismatch.", 403);
  }

  if (request.headers.get("x-requested-with") !== "KiroDesk-Cockpit") {
    return jsonBffError("CSRF_HEADER_MISSING", "Missing cockpit request header.", 403);
  }

  return null;
}

export async function proxyToEdgeApi(
  request: NextRequest,
  segments: string[],
): Promise<Response> {
  const csrfError = validateCsrfBoundary(request);
  if (csrfError) {
    return csrfError;
  }

  let user;
  const sessionToken = tokenFromRequest(request) ?? "";
  try {
    user = await userFromToken(sessionToken);
  } catch {
    // Fail closed: any account-service failure denies access (never a fallback identity).
    return jsonBffError("AUTH_UNAVAILABLE", "Account service is unavailable.", 503);
  }
  if (!user) {
    return jsonBffError("AUTH_REQUIRED", "Sign in to continue.", 401);
  }

  const upstreamPath = resolveUpstreamPath(segments);
  if (!upstreamPath) {
    return jsonBffError("FORBIDDEN_UPSTREAM_PATH", "Endpoint is not exposed by BFF.", 403);
  }

  if (upstreamPath === "/api/kiro/projects" && request.method !== "GET" && user.role !== "owner") {
    return jsonBffError("FORBIDDEN", "Only an owner can create projects.", 403);
  }

  // The board's Kiro account pays for every run on it: only owners see it or change it.
  // Members may see whether the board has a Kiro account and connect one when it has none: the board
  // itself refuses a sign-in while an account is connected unless `replace` is set, which members
  // cannot send. Replacing, signing out and resetting stay owner-only.
  if (upstreamPath.startsWith("/api/kiro/auth") && user.role !== "owner") {
    const method = request.method.toUpperCase();
    const memberRead = method === "GET" && (upstreamPath === "/api/kiro/auth" || upstreamPath === "/api/kiro/auth/usage");
    let memberConnect =
      method === "POST" && (upstreamPath === "/api/kiro/auth/login/cancel" || upstreamPath === "/api/kiro/auth/login/callback");
    if (method === "POST" && upstreamPath === "/api/kiro/auth/login") {
      const body = (await request.clone().json().catch(() => null)) as { replace?: unknown } | null;
      memberConnect = Boolean(body) && body?.replace !== true;
    }
    if (!memberRead && !memberConnect) {
      return jsonBffError("FORBIDDEN", "Only an owner can manage the board's Kiro account.", 403);
    }
  }

  // Agent definitions decide what Kiro may do unattended: only owners may change them (BFLA).
  if (upstreamPath.startsWith("/api/kiro/agents/") && request.method !== "GET" && user.role !== "owner") {
    return jsonBffError("FORBIDDEN", "Only an owner can change agents.", 403);
  }

  // Steering, skills, hooks and workflows shape every Kiro run on the board: owners only (BFLA).
  if (upstreamPath.startsWith("/api/kiro/assets/") && request.method !== "GET" && user.role !== "owner") {
    return jsonBffError("FORBIDDEN", "Only an owner can change project files.", 403);
  }

  // What Kiro remembers and which tool servers it can reach change every run: owners only.
  if (
    (upstreamPath.startsWith("/api/kiro/memory") || upstreamPath.startsWith("/api/kiro/mcp/servers")) &&
    request.method !== "GET" &&
    user.role !== "owner"
  ) {
    return jsonBffError("FORBIDDEN", "Only an owner can change memory or tool servers.", 403);
  }

  // Editing, uploading, downloading and deleting workspace files: owners only, every method (BFLA).
  // Workspaces are not per user yet, so a member would be changing the owner's files.
  if (upstreamPath.startsWith("/api/edge/fs/") && user.role !== "owner") {
    return jsonBffError("FORBIDDEN", "Only an owner can manage files on the board.", 403);
  }

  // The app preview opens local apps on the board in its browser: owners only.
  if (upstreamPath === "/api/edge/preview" && user.role !== "owner") {
    return jsonBffError("FORBIDDEN", "Only an owner can preview apps on the board.", 403);
  }

  const token = process.env.KIRODESK_OPERATOR_TOKEN?.trim() || "";
  if (!token) {
    return jsonBffError(
      "BFF_TOKEN_UNCONFIGURED",
      "Server-side operator token is not configured.",
      503,
    );
  }

  // A selected board is reached through the cloud relay; otherwise the configured edge API.
  const boardId = request.headers.get("x-kd-board")?.trim() || null;
  if (boardId !== null && !/^[A-Za-z0-9_-]{1,64}$/.test(boardId)) {
    return jsonBffError("INVALID_BOARD", "Invalid board selection.", 400);
  }

  let baseOrigin: URL;
  let basePath: string;
  try {
    if (boardId) {
      baseOrigin = resolveAuthOrigin();
      basePath = `/v1/devices/${boardId}/proxy`;
    } else {
      baseOrigin = resolveBaseOrigin();
      basePath = baseOrigin.pathname.replace(/\/+$/, "");
    }
  } catch {
    return jsonBffError("BFF_UPSTREAM_INVALID", "Configured upstream API URL is invalid.", 500);
  }
  const query = new URLSearchParams(request.nextUrl.search);
  const querySession = query.get("session_id");
  if (querySession !== null) {
    query.set("session_id", scopeSessionId(user.id, querySession));
  }
  // Approval listings are always limited to the caller's own sessions, whatever the client sent.
  query.delete("session_prefix");
  if (upstreamPath === "/api/approvals" && request.method === "GET") {
    query.set("session_prefix", sessionPrefix(user.id));
  }
  const queryString = query.toString();
  const targetUrl = new URL(
    `${basePath}${upstreamPath}${queryString ? `?${queryString}` : ""}`,
    baseOrigin.origin,
  );
  const outboundHeaders = new Headers();
  outboundHeaders.set("authorization", `Bearer ${token}`);
  outboundHeaders.set("x-request-id", crypto.randomUUID().replace(/-/g, ""));
  if (boardId) {
    // The relay checks that this signed-in account may use the selected board.
    outboundHeaders.set("x-kd-session", sessionToken);
  }

  const accept = request.headers.get("accept");
  if (accept) {
    outboundHeaders.set("accept", accept);
  }
  const contentType = request.headers.get("content-type");
  if (contentType) {
    outboundHeaders.set("content-type", contentType);
  }

  let bodyText: string | undefined;
  let liveKiroRun = false;
  if (request.method !== "GET" && request.method !== "HEAD") {
    // Session scoping and the credit check read the JSON body, so other body types are refused.
    const hasBody = request.headers.get("content-length") !== "0" && request.body !== null;
    if (hasBody && !contentType?.toLowerCase().includes("application/json")) {
      return jsonBffError("UNSUPPORTED_MEDIA_TYPE", "Request bodies must be JSON.", 415);
    }
    const rawLength = request.headers.get("content-length");
    if (rawLength !== null) {
      if (!/^\d+$/.test(rawLength.trim())) {
        return jsonBffError("INVALID_CONTENT_LENGTH", "Invalid Content-Length header.", 400);
      }
      if (Number(rawLength) > MAX_BFF_BODY_BYTES) {
        return jsonBffError("PAYLOAD_TOO_LARGE", "Request body exceeds maximum allowed size.", 413);
      }
    }
    bodyText = await request.text();
    if (Buffer.byteLength(bodyText, "utf8") > MAX_BFF_BODY_BYTES) {
      return jsonBffError("PAYLOAD_TOO_LARGE", "Request body exceeds maximum allowed size.", 413);
    }
    if (contentType?.toLowerCase().includes("application/json")) {
      try {
        const parsed: unknown = JSON.parse(bodyText);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const record = parsed as Record<string, unknown>;
          // Anything not explicitly free (local) may spend Kiro credits, including router-chosen "auto".
          liveKiroRun = record.mode_override !== "local";
          if (typeof record.session_id === "string") {
            record.session_id = scopeSessionId(user.id, record.session_id);
            bodyText = JSON.stringify(record);
          }
        }
      } catch {
        // Malformed JSON is forwarded unchanged so the upstream validator rejects it.
      }
    }
  }

  // Deciding an approval requires that it belongs to the caller (BOLA): check before forwarding.
  const decisionMatch = /^\/api\/approvals\/([A-Za-z0-9_-]{1,64})\/decision$/.exec(upstreamPath);
  if (decisionMatch && request.method === "POST") {
    try {
      const listUrl = new URL(`${basePath}/api/approvals?session_prefix=${encodeURIComponent(sessionPrefix(user.id))}`, baseOrigin.origin);
      const owned = await fetch(listUrl, {
        method: "GET",
        headers: outboundHeaders,
        cache: "no-store",
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      const parsed = (await owned.json().catch(() => null)) as { data?: { approvals?: Array<{ id?: string }> } } | null;
      if (!owned.ok || !parsed?.data?.approvals?.some((item) => item.id === decisionMatch[1])) {
        return jsonBffError("NOT_FOUND", "Approval not found.", 404);
      }
    } catch {
      return jsonBffError("UPSTREAM_UNREACHABLE", "Edge node API is unreachable.", 502);
    }
  }

  // No credit cap in KiroDesk: runs spend the credits of the Kiro account signed in on the board,
  // and that plan's own limit applies. Usage is still metered for the "credits used" display.
  const isRunStream = upstreamPath === "/api/kiro/runs/stream" && request.method === "POST";

  try {
    const upstreamRes = await fetch(targetUrl, {
      method: request.method,
      headers: outboundHeaders,
      body: bodyText,
      cache: "no-store",
      signal: AbortSignal.timeout(isRunStream ? RUN_STREAM_TIMEOUT_MS : UPSTREAM_TIMEOUT_MS),
    });

    const respHeaders = new Headers();
    respHeaders.set("Cache-Control", "no-store");
    respHeaders.set("X-Content-Type-Options", "nosniff");

    const respType = upstreamRes.headers.get("content-type") || "application/json";
    respHeaders.set("Content-Type", respType);

    const requestId = upstreamRes.headers.get("x-request-id");
    if (requestId) {
      respHeaders.set("X-Request-Id", requestId);
    }

    const responseBody =
      isRunStream && upstreamRes.ok && upstreamRes.body
        ? meterRunStream(upstreamRes.body, (credits) => recordUsage(sessionToken, credits))
        : upstreamRes.body;

    return new Response(responseBody, {
      status: upstreamRes.status,
      headers: respHeaders,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      return jsonBffError("UPSTREAM_TIMEOUT", "Edge node API timed out.", 504);
    }
    return jsonBffError(
      "UPSTREAM_UNREACHABLE",
      "Edge node API is unreachable.",
      502,
    );
  }
}
