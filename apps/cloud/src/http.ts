import { timingSafeEqual } from "./crypto";
import type { Env } from "./env";

export function getRequestId(request: Request): string {
  const incoming = request.headers.get("x-request-id")?.trim();
  if (incoming && incoming.length <= 64) {
    return incoming;
  }
  return crypto.randomUUID().replace(/-/g, "");
}

export function parseAllowedOrigins(raw?: string): Set<string> {
  if (!raw) {
    return new Set();
  }
  return new Set(
    raw
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0 && item !== "*"),
  );
}

export function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("origin")?.trim();
  const allowed = parseAllowedOrigins(env.ALLOWED_ORIGINS);
  const headers: Record<string, string> = {
    Vary: "Origin",
  };
  if (origin && allowed.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Methods"] = "GET,POST,PUT,PATCH,DELETE,OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Authorization,Content-Type,X-Request-Id,X-Device-Token";
    headers["Access-Control-Allow-Credentials"] = "true";
  }
  return headers;
}

export function jsonOk(
  data: unknown,
  requestId: string,
  extraHeaders: Record<string, string> = {},
  status = 200,
): Response {
  return new Response(
    JSON.stringify({
      ok: true,
      data,
      meta: { request_id: requestId },
    }),
    {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": requestId,
        ...extraHeaders,
      },
    },
  );
}

export function jsonError(
  code: string,
  message: string,
  requestId: string,
  status: number,
  opts: {
    field?: string | null;
    retryable?: boolean;
    headers?: Record<string, string>;
  } = {},
): Response {
  return new Response(
    JSON.stringify({
      ok: false,
      error: {
        code,
        message,
        field: opts.field ?? null,
        retryable: opts.retryable ?? status >= 500,
      },
      meta: { request_id: requestId },
    }),
    {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": requestId,
        ...(opts.headers ?? {}),
      },
    },
  );
}

export function requireOperator(
  request: Request,
  env: Env,
  requestId: string,
  extraHeaders: Record<string, string> = {},
): Response | null {
  const expected = env.OPERATOR_TOKEN?.trim() ?? "";
  if (!expected) {
    return jsonError(
      "OPERATOR_AUTH_UNCONFIGURED",
      "Operator authentication is not configured.",
      requestId,
      401,
      { headers: extraHeaders },
    );
  }

  const authHeader = request.headers.get("authorization") ?? "";
  const spaceIdx = authHeader.indexOf(" ");
  const scheme = spaceIdx >= 0 ? authHeader.slice(0, spaceIdx).toLowerCase() : "";
  const token = spaceIdx >= 0 ? authHeader.slice(spaceIdx + 1) : "";

  if (scheme !== "bearer" || !token || !timingSafeEqual(token, expected)) {
    return jsonError(
      "UNAUTHORIZED",
      "Valid operator bearer token required.",
      requestId,
      401,
      { headers: extraHeaders },
    );
  }

  return null;
}
