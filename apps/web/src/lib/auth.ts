import "server-only";

import { createHash, randomBytes, scrypt, type ScryptOptions } from "node:crypto";
import { cookies } from "next/headers";
import type { NextRequest, NextResponse } from "next/server";

import { SESSION_COOKIE, SESSION_MAX_AGE_SECONDS, type SessionUser } from "@/lib/auth-constants";

/**
 * Account/session layer for the cockpit BFF.
 *
 * - Passwords: scrypt (N=2^15, r=8, p=1). The BFF derives the key; the account service (Cloud Relay)
 *   compares it and stores only a SHA-256 of it. No password hash is ever sent to the BFF.
 * - Sessions: 256-bit opaque token in a `__Host-` cookie. The Cloud Relay stores only its SHA-256 and
 *   identifies the account from it on every user-scoped call (`X-KD-Session`).
 * - Fail closed: any failure of the account service denies access, never grants a fallback identity.
 */

const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAX_N = 131072;
const SCRYPT_MAXMEM = 128 * 1024 * 1024;
const AUTH_TIMEOUT_MS = 8000;
const SESSION_CACHE_TTL_MS = 15_000;
const SESSION_CACHE_MAX = 500;

const BLOCKED_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "metadata.goog"]);

export class AuthBackendError extends Error {
  constructor(message = "Account service is unavailable.") {
    super(message);
    this.name = "AuthBackendError";
  }
}

function scryptAsync(password: string, salt: Buffer, keylen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (err, derived) => (err ? reject(err) : resolve(derived)));
  });
}

/** Encoded hash for a new password: scrypt$N$r$p$salt$derivedKey (the Cloud Relay stores a digest of it). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export interface Kdf {
  n: number;
  r: number;
  p: number;
  salt: string;
  keylen: number;
}

/** Derive the login proof for the parameters the Cloud Relay returned. Returns null if they are unsafe. */
export async function deriveProof(password: string, kdf: Kdf | null | undefined): Promise<string | null> {
  if (!kdf) return null;
  const { n, r, p, salt, keylen } = kdf;
  if (![n, r, p, keylen].every(Number.isInteger) || n < 1024 || n > SCRYPT_MAX_N || r < 1 || r > 16 || p < 1 || p > 4) {
    return null;
  }
  if (keylen < 16 || keylen > 128 || typeof salt !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(salt)) return null;
  const derived = await scryptAsync(password, Buffer.from(salt, "base64url"), keylen, { N: n, r, p, maxmem: SCRYPT_MAXMEM });
  return derived.toString("base64url");
}

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/.test(email) ? email : null;
}

/** Returns a user-facing problem or null. Length-based per NIST 800-63B; paste is always allowed. */
export function passwordProblem(password: unknown, email: string): string | null {
  if (typeof password !== "string") return "Password is required.";
  if (password.length < 12) return "Use at least 12 characters.";
  if (password.length > 128) return "Use at most 128 characters.";
  if (password.toLowerCase() === email || new Set(password).size < 5) {
    return "Choose a less predictable password.";
  }
  return null;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function clientKey(request: NextRequest): string {
  const forwarded = request.headers.get("x-vercel-forwarded-for") ?? request.headers.get("x-real-ip");
  const first = (forwarded ?? request.headers.get("x-forwarded-for") ?? "unknown").split(",")[0].trim();
  return sha256Hex(first || "unknown");
}

function authBase(): { origin: URL; token: string } {
  const raw = (process.env.KIRODESK_AUTH_URL ?? "").trim();
  const token = (process.env.KIRODESK_OPERATOR_TOKEN ?? "").trim();
  if (!raw || !token) throw new AuthBackendError("Account service is not configured.");
  let origin: URL;
  try {
    origin = new URL(raw);
  } catch {
    throw new AuthBackendError("Account service URL is invalid.");
  }
  const host = origin.hostname.toLowerCase();
  if ((origin.protocol !== "https:" && origin.protocol !== "http:") || BLOCKED_HOSTS.has(host) || host.startsWith("169.254.")) {
    throw new AuthBackendError("Account service URL is not allowed.");
  }
  return { origin, token };
}

/** Origin and service token of the account service, for the board proxy. */
export function accountService(): { origin: URL; token: string } {
  return authBase();
}

export interface AuthResponse<T = Record<string, unknown>> {
  status: number;
  data: T | null;
  code: string | null;
}

/**
 * Call the internal account service (Cloud Relay). Pass the raw session token for user-scoped routes:
 * the Cloud Relay identifies the account from it. Network failures and 5xx raise AuthBackendError.
 */
export async function authCall<T = Record<string, unknown>>(
  path: string,
  body?: Record<string, unknown>,
  method: "GET" | "POST" = "POST",
  session?: string | null,
): Promise<AuthResponse<T>> {
  const { origin, token } = authBase();
  let res: Response;
  try {
    res = await fetch(new URL(path, origin.origin), {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(session ? { "x-kd-session": session } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
    });
  } catch {
    throw new AuthBackendError();
  }
  if (res.status >= 500) throw new AuthBackendError();

  type Envelope = { ok?: boolean; data?: T; error?: { code?: string } };
  let parsed: Envelope | null;
  try {
    parsed = (await res.json()) as Envelope | null;
  } catch {
    throw new AuthBackendError();
  }
  return { status: res.status, data: parsed?.ok ? (parsed.data ?? null) : null, code: parsed?.error?.code ?? null };
}

const sessionCache = new Map<string, { user: SessionUser; until: number }>();

export function forgetSession(tokenHash: string): void {
  sessionCache.delete(tokenHash);
}

/** Resolve a raw cookie token to its user. Returns null for invalid sessions; throws if the service is down. */
export async function userFromToken(token: string | undefined | null): Promise<SessionUser | null> {
  if (!token || token.length < 32 || token.length > 128) return null;
  const tokenHash = sha256Hex(token);
  const cached = sessionCache.get(tokenHash);
  if (cached && cached.until > Date.now()) return cached.user;

  const res = await authCall<{ user: SessionUser }>("/v1/auth/sessions/verify", { token_hash: tokenHash });
  if (res.status !== 200 || !res.data?.user) {
    sessionCache.delete(tokenHash);
    return null;
  }
  if (sessionCache.size >= SESSION_CACHE_MAX) sessionCache.clear();
  sessionCache.set(tokenHash, { user: res.data.user, until: Date.now() + SESSION_CACHE_TTL_MS });
  return res.data.user;
}

export function tokenFromRequest(request: NextRequest): string | undefined {
  return request.cookies.get(SESSION_COOKIE)?.value;
}

/** For Server Components: the signed-in user, or null (fail closed on any backend problem). */
export async function getCurrentUser(): Promise<SessionUser | null> {
  try {
    const store = await cookies();
    return await userFromToken(store.get(SESSION_COOKIE)?.value);
  } catch {
    return null;
  }
}

export async function accountsBootstrapped(): Promise<boolean | null> {
  try {
    const res = await authCall<{ bootstrapped: boolean }>("/v1/auth/status", undefined, "GET");
    return res.data ? res.data.bootstrapped : null;
  } catch {
    return null;
  }
}

/** A fresh session token and the fields the Cloud Relay stores with it (it never sees the raw token). */
export function newSession(request: NextRequest): { token: string; fields: Record<string, string> } {
  const token = randomBytes(32).toString("base64url");
  return {
    token,
    fields: {
      token_hash: sha256Hex(token),
      user_agent: (request.headers.get("user-agent") ?? "").slice(0, 200),
      ip_hash: clientKey(request),
    },
  };
}

export function setSessionCookie(response: NextResponse, token: string): void {
  response.cookies.set({
    name: SESSION_COOKIE,
    value: token,
    httpOnly: true,
    secure: true,
    sameSite: "strict",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set({
    name: SESSION_COOKIE,
    value: "",
    httpOnly: true,
    secure: true,
    sameSite: "strict",
    path: "/",
    maxAge: 0,
  });
}

/** Namespace a client-chosen session id by account so run budgets and approvals never cross users. */
export function sessionPrefix(userId: string): string {
  return `u${userId.slice(0, 12)}_`;
}

export function scopeSessionId(userId: string, clientId: string): string {
  return `${sessionPrefix(userId)}${clientId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48)}`;
}
