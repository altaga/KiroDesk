import "server-only";

import { NextRequest, NextResponse } from "next/server";

import { AuthBackendError, authCall, tokenFromRequest, userFromToken } from "@/lib/auth";
import type { SessionUser } from "@/lib/auth-constants";
import { jsonBffError, validateCsrfBoundary } from "@/lib/bff";

export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** The signed-in user plus the raw session token the Cloud Relay uses to identify them. */
export type AuthedUser = SessionUser & { sessionToken: string };

export function ok(data: unknown, status = 200): NextResponse {
  return NextResponse.json(
    { ok: true, data, meta: { request_id: crypto.randomUUID().replace(/-/g, "") } },
    { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
  );
}

export async function readJsonBody(
  request: NextRequest,
  allowed: readonly string[],
  maxBytes = 131_072,
): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) return null;
  try {
    const parsed: unknown = text.length ? JSON.parse(text) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const body = parsed as Record<string, unknown>;
    return Object.keys(body).every((key) => allowed.includes(key)) ? body : null;
  } catch {
    return null;
  }
}

/**
 * Standard route pipeline: CSRF (mutating) -> authenticate -> handler.
 * Any account-service failure denies the request (fail closed).
 */
export async function withUser(
  request: NextRequest,
  handler: (user: AuthedUser) => Promise<NextResponse>,
): Promise<NextResponse> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    const csrf = validateCsrfBoundary(request);
    if (csrf) return csrf;
  }
  try {
    const token = tokenFromRequest(request);
    const user = await userFromToken(token);
    if (!user || !token) return jsonBffError("AUTH_REQUIRED", "Sign in to continue.", 401);
    return await handler({ ...user, sessionToken: token });
  } catch (err) {
    if (err instanceof AuthBackendError) {
      return jsonBffError("AUTH_UNAVAILABLE", "Account service is unavailable.", 503);
    }
    return jsonBffError("INTERNAL_ERROR", "Unexpected error.", 500);
  }
}

/** Call a user-scoped Cloud Relay route as this user; map Cloud Relay failures to safe client errors. */
export async function callForUser<T = Record<string, unknown>>(
  path: string,
  user: AuthedUser,
  extra: Record<string, unknown> = {},
): Promise<{ response: NextResponse | null; data: T | null; status: number }> {
  const result = await authCall<T>(path, extra, "POST", user.sessionToken);
  if (result.status === 401) return { response: jsonBffError("AUTH_REQUIRED", "Sign in to continue.", 401), data: null, status: 401 };
  if (result.status === 404) return { response: jsonBffError("NOT_FOUND", "Not found.", 404), data: null, status: 404 };
  if (result.status === 409) return { response: jsonBffError(result.code ?? "CONFLICT", "Request conflicts with the current state.", 409), data: null, status: 409 };
  if (result.status === 422) return { response: jsonBffError("VALIDATION_ERROR", "Invalid request.", 422), data: null, status: 422 };
  if (result.status < 200 || result.status >= 300 || !result.data) {
    return { response: jsonBffError("UPSTREAM_ERROR", "The request could not be completed.", 502), data: null, status: result.status };
  }
  return { response: null, data: result.data, status: result.status };
}
