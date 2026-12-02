import { timingSafeEqual } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import {
  accountsBootstrapped,
  AuthBackendError,
  authCall,
  clearSessionCookie,
  clientKey,
  deriveProof,
  forgetSession,
  hashPassword,
  type Kdf,
  newSession,
  normalizeEmail,
  passwordProblem,
  setSessionCookie,
  sha256Hex,
  tokenFromRequest,
  userFromToken,
} from "@/lib/auth";
import type { SessionUser } from "@/lib/auth-constants";
import { jsonBffError, validateCsrfBoundary } from "@/lib/bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 8192;
const GENERIC_LOGIN_ERROR = "Invalid email or password.";

interface RouteParams {
  params: Promise<{ action: string }>;
}

type Begin = { locked: boolean; kdf: Kdf | null };

function ok(data: unknown, status = 200): NextResponse {
  return NextResponse.json(
    { ok: true, data, meta: { request_id: crypto.randomUUID().replace(/-/g, "") } },
    { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
  );
}

async function readJson(request: NextRequest, allowed: readonly string[]): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const body = parsed as Record<string, unknown>;
    return Object.keys(body).every((key) => allowed.includes(key)) ? body : null;
  } catch {
    return null;
  }
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function currentUser(request: NextRequest): Promise<SessionUser | null> {
  return userFromToken(tokenFromRequest(request));
}

/** Signs out the cookie's previous session, if any, before a new one is issued. */
async function dropPreviousSession(request: NextRequest): Promise<void> {
  const previous = tokenFromRequest(request);
  if (!previous) return;
  const previousHash = sha256Hex(previous);
  forgetSession(previousHash);
  await authCall("/v1/auth/sessions/revoke", { token_hash: previousHash }).catch(() => null);
}

async function handle(request: NextRequest, action: string): Promise<NextResponse> {
  const isRead = request.method === "GET";

  if (!isRead) {
    const csrf = validateCsrfBoundary(request);
    if (csrf) return csrf;
  }

  switch (`${request.method} ${action}`) {
    case "GET status": {
      const bootstrapped = await accountsBootstrapped();
      if (bootstrapped === null) {
        return jsonBffError("AUTH_UNAVAILABLE", "Account service is unavailable.", 503);
      }
      return ok({ bootstrapped });
    }

    case "GET session": {
      const user = await currentUser(request);
      return user ? ok({ user }) : jsonBffError("AUTH_REQUIRED", "Sign in to continue.", 401);
    }

    case "POST login": {
      const body = await readJson(request, ["email", "password"]);
      const email = body ? normalizeEmail(body.email) : null;
      const password = body && typeof body.password === "string" ? body.password : null;
      if (!email || !password || password.length > 128) {
        return jsonBffError("AUTH_INVALID", GENERIC_LOGIN_ERROR, 401);
      }
      const ipKey = clientKey(request);

      const begin = await authCall<Begin>("/v1/auth/login/begin", { email, ip_key: ipKey });
      if (begin.status !== 200 || !begin.data) {
        return jsonBffError("AUTH_UNAVAILABLE", "Account service is unavailable.", 503);
      }
      if (begin.data.locked) {
        return jsonBffError("AUTH_LOCKED", "Too many attempts. Try again in a few minutes.", 429);
      }
      // Unknown emails get stable decoy parameters, so this costs the same either way.
      const proof = await deriveProof(password, begin.data.kdf);
      if (!proof) return jsonBffError("AUTH_UNAVAILABLE", "Account service is unavailable.", 503);

      const session = newSession(request);
      const finish = await authCall<{ user: SessionUser }>("/v1/auth/login/finish", {
        email,
        ip_key: ipKey,
        proof,
        ...session.fields,
      });
      if (finish.status === 429) {
        return jsonBffError("AUTH_LOCKED", "Too many attempts. Try again in a few minutes.", 429);
      }
      if (finish.status !== 201 || !finish.data?.user) {
        return jsonBffError("AUTH_INVALID", GENERIC_LOGIN_ERROR, 401);
      }

      await dropPreviousSession(request);
      const response = ok({ user: finish.data.user });
      setSessionCookie(response, session.token);
      return response;
    }

    case "POST register": {
      const body = await readJson(request, ["email", "password", "invite_code", "bootstrap_code"]);
      const email = body ? normalizeEmail(body.email) : null;
      if (!body || !email) {
        return jsonBffError("VALIDATION_ERROR", "A valid email is required.", 422);
      }
      const problem = passwordProblem(body.password, email);
      if (problem) return jsonBffError("VALIDATION_ERROR", problem, 422);

      const bootstrapped = await accountsBootstrapped();
      if (bootstrapped === null) {
        return jsonBffError("AUTH_UNAVAILABLE", "Account service is unavailable.", 503);
      }

      // Throttle before spending CPU on scrypt: shares the lockout ledger with login.
      const ipKey = clientKey(request);
      const gate = await authCall<Begin>("/v1/auth/login/begin", { email, ip_key: ipKey });
      if (gate.status !== 200 || !gate.data) {
        return jsonBffError("AUTH_UNAVAILABLE", "Account service is unavailable.", 503);
      }
      if (gate.data.locked) {
        return jsonBffError("AUTH_LOCKED", "Too many attempts. Try again in a few minutes.", 429);
      }

      const passwordHash = await hashPassword(body.password as string);
      const session = newSession(request);
      let payload: Record<string, unknown>;

      if (!bootstrapped) {
        const expected = (process.env.KIRODESK_BOOTSTRAP_CODE ?? "").trim();
        const supplied = typeof body.bootstrap_code === "string" ? body.bootstrap_code.trim() : "";
        if (!expected || !safeEqual(supplied, expected)) {
          await authCall("/v1/auth/login/fail", { email, ip_key: ipKey });
          return jsonBffError("SETUP_CODE_INVALID", "The setup code is not valid.", 403);
        }
        payload = { email, password_hash: passwordHash, bootstrap: true, ...session.fields };
      } else {
        const invite = typeof body.invite_code === "string" ? body.invite_code : "";
        payload = { email, password_hash: passwordHash, invite_code: invite, ...session.fields };
      }

      const created = await authCall<{ user: { id: string; email: string; role: string } }>(
        "/v1/auth/register",
        payload,
      );
      if (created.status !== 201 || !created.data) {
        if (created.status === 403) {
          await authCall("/v1/auth/login/fail", { email, ip_key: ipKey });
        }
        const status = created.status === 409 ? 409 : created.status === 403 ? 403 : 422;
        const message =
          created.code === "EMAIL_TAKEN"
            ? "An account with this email already exists."
            : created.code === "ALREADY_BOOTSTRAPPED"
              ? "This workspace is already set up."
              : "The invitation is invalid or expired.";
        return jsonBffError(created.code ?? "REGISTER_FAILED", message, status);
      }

      await dropPreviousSession(request);
      const response = ok({ user: created.data.user }, 201);
      setSessionCookie(response, session.token);
      return response;
    }

    case "POST account": {
      const token = tokenFromRequest(request) ?? "";
      const user = await currentUser(request);
      if (!user || !token) return jsonBffError("AUTH_REQUIRED", "Sign in to continue.", 401);
      const body = await readJson(request, ["current_password", "new_password", "new_email"]);
      if (!body || typeof body.current_password !== "string" || body.current_password.length > 128) {
        return jsonBffError("VALIDATION_ERROR", "Enter your current password.", 422);
      }
      const newEmail = body.new_email === undefined || body.new_email === "" ? undefined : normalizeEmail(body.new_email);
      if (newEmail === null) return jsonBffError("VALIDATION_ERROR", "Enter a valid email.", 422);
      const newPassword = typeof body.new_password === "string" && body.new_password.length > 0 ? body.new_password : undefined;
      if (newEmail === undefined && newPassword === undefined) {
        return jsonBffError("VALIDATION_ERROR", "Enter a new email or a new password.", 422);
      }
      if (newPassword !== undefined) {
        const problem = passwordProblem(newPassword, newEmail ?? user.email);
        if (problem) return jsonBffError("VALIDATION_ERROR", problem, 422);
        if (newPassword === body.current_password) {
          return jsonBffError("VALIDATION_ERROR", "Choose a password different from the current one.", 422);
        }
      }

      // The Cloud Relay checks the current password; failures share the login throttle.
      const ipKey = clientKey(request);
      const begin = await authCall<Begin>("/v1/auth/login/begin", { email: user.email, ip_key: ipKey });
      if (begin.status !== 200 || !begin.data) {
        return jsonBffError("AUTH_UNAVAILABLE", "Account service is unavailable.", 503);
      }
      if (begin.data.locked) {
        return jsonBffError("AUTH_LOCKED", "Too many attempts. Try again in a few minutes.", 429);
      }
      const proof = await deriveProof(body.current_password, begin.data.kdf);
      if (!proof) return jsonBffError("AUTH_UNAVAILABLE", "Account service is unavailable.", 503);

      const updated = await authCall<{ user: { id: string; email: string; role: string } }>(
        "/v1/auth/account/update",
        {
          current_proof: proof,
          ip_key: ipKey,
          ...(newEmail !== undefined ? { email: newEmail } : {}),
          ...(newPassword !== undefined ? { password_hash: await hashPassword(newPassword) } : {}),
        },
        "POST",
        token,
      );
      if (updated.status === 403) return jsonBffError("AUTH_INVALID", "Your current password is incorrect.", 403);
      if (updated.status === 429) return jsonBffError("AUTH_LOCKED", "Too many attempts. Try again in a few minutes.", 429);
      if (updated.status === 409) return jsonBffError("EMAIL_TAKEN", "An account with this email already exists.", 409);
      if (updated.status !== 200 || !updated.data) {
        return jsonBffError("ACCOUNT_UPDATE_FAILED", "Could not update the account.", 502);
      }
      forgetSession(sha256Hex(token)); // refresh the cached identity (new email)
      return ok({ user: updated.data.user });
    }

    case "POST logout": {
      const token = tokenFromRequest(request);
      if (token) {
        const tokenHash = sha256Hex(token);
        forgetSession(tokenHash);
        await authCall("/v1/auth/sessions/revoke", { token_hash: tokenHash }).catch(() => null);
      }
      const response = ok({ signed_out: true });
      clearSessionCookie(response);
      return response;
    }

    case "POST invites": {
      const token = tokenFromRequest(request) ?? "";
      const user = await currentUser(request);
      if (!user || !token) return jsonBffError("AUTH_REQUIRED", "Sign in to continue.", 401);
      if (user.role !== "owner") return jsonBffError("FORBIDDEN", "Only an owner can invite users.", 403);
      const result = await authCall<{ code: string; expires_in_hours: number }>("/v1/auth/invites", {}, "POST", token);
      if (result.status !== 201 || !result.data) {
        return jsonBffError("INVITE_FAILED", "Could not create the invitation.", 502);
      }
      return ok(result.data, 201);
    }

    case "GET users": {
      const token = tokenFromRequest(request) ?? "";
      const user = await currentUser(request);
      if (!user || !token) return jsonBffError("AUTH_REQUIRED", "Sign in to continue.", 401);
      if (user.role !== "owner") return jsonBffError("FORBIDDEN", "Only an owner can list users.", 403);
      const result = await authCall("/v1/auth/users/list", {}, "POST", token);
      if (result.status !== 200 || !result.data) {
        return jsonBffError("USERS_UNAVAILABLE", "Could not load users.", 502);
      }
      return ok(result.data);
    }

    case "POST users": {
      const token = tokenFromRequest(request) ?? "";
      const user = await currentUser(request);
      if (!user || !token) return jsonBffError("AUTH_REQUIRED", "Sign in to continue.", 401);
      if (user.role !== "owner") return jsonBffError("FORBIDDEN", "Only an owner can manage users.", 403);
      const body = await readJson(request, ["user_id", "status"]);
      if (!body || typeof body.user_id !== "string" || (body.status !== "active" && body.status !== "disabled")) {
        return jsonBffError("VALIDATION_ERROR", "Invalid request body.", 422);
      }
      const result = await authCall(
        "/v1/auth/users/status",
        { user_id: body.user_id, status: body.status },
        "POST",
        token,
      );
      if (result.status !== 200) {
        return jsonBffError(result.code ?? "USER_UPDATE_FAILED", "Could not update the user.", result.status === 403 ? 403 : 422);
      }
      return ok(result.data);
    }

    default:
      return jsonBffError("NOT_FOUND", "Endpoint not found.", 404);
  }
}

async function guarded(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  const { action } = await params;
  try {
    return await handle(request, action);
  } catch (err) {
    if (err instanceof AuthBackendError) {
      return jsonBffError("AUTH_UNAVAILABLE", "Account service is unavailable.", 503);
    }
    return jsonBffError("INTERNAL_ERROR", "Unexpected error.", 500);
  }
}

export const GET = guarded;
export const POST = guarded;
