import { randomToken, sha256Base64Url, sha256Hex, timingSafeEqual } from "./crypto";
import type { Env } from "./env";
import { jsonError, jsonOk } from "./http";
import { type Actor, actorFromHash, SESSION_ABSOLUTE_SECONDS } from "./session";

/**
 * Account store for the operator cockpit. Every route here is internal: the Cloud Relay only
 * reaches this code after the BFF presented the service bearer token.
 *
 * Password checks happen here, not in the BFF. The BFF asks for the scrypt parameters and salt
 * (`login/begin`), derives the key from the typed password, and sends that key as `proof`
 * (`login/finish`). Only a SHA-256 of the derived key is stored, and no password hash ever
 * leaves the Cloud Relay. Sessions are created only by a successful login or registration.
 */

const LOCKOUT_WINDOW_SECONDS = 15 * 60;
const MAX_FAILS_PER_EMAIL = 5;
const MAX_FAILS_PER_NETWORK = 30;
const MAX_INVITE_TTL_HOURS = 24 * 14;
const KDF_DEFAULT = { n: 32768, r: 8, p: 1, keylen: 64 };

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;
// Encoded hash sent by the BFF on register and password change: scrypt$N$r$p$salt$derivedKey.
const HASH_V1_RE = /^scrypt\$(\d{4,7})\$(\d{1,2})\$(\d{1,2})\$([A-Za-z0-9_-]{16,128})\$([A-Za-z0-9_-]{32,256})$/;
// Stored form: scrypt2$N$r$p$salt$sha256hex(derivedKey).
const HASH_V2_RE = /^scrypt2\$(\d{4,7})\$(\d{1,2})\$(\d{1,2})\$([A-Za-z0-9_-]{16,128})\$([a-f0-9]{64})$/;
const PROOF_RE = /^[A-Za-z0-9_-]{32,256}$/;
const HEX64_RE = /^[a-f0-9]{64}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

type Ctx = { env: Env; requestId: string; cors: Record<string, string>; actor: Actor | null };

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: "owner" | "member";
  status: "active" | "disabled";
}

interface Kdf {
  n: number;
  r: number;
  p: number;
  salt: string;
  keylen: number;
}

function fail(ctx: Ctx, code: string, message: string, status: number, field?: string): Response {
  return jsonError(code, message, ctx.requestId, status, { field: field ?? null, headers: ctx.cors });
}

function ok(ctx: Ctx, data: unknown, status = 200): Response {
  return jsonOk(data, ctx.requestId, ctx.cors, status);
}

/** Parse a JSON object and reject unknown keys (BOPLA input allowlist). */
async function readBody(
  request: Request,
  allowed: readonly string[],
): Promise<Record<string, unknown> | null> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const body = parsed as Record<string, unknown>;
  return Object.keys(body).every((key) => allowed.includes(key)) ? body : null;
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
}

function str(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
}

/** Convert the BFF's encoded hash to the stored form, or null if it is malformed. */
async function toStoredHash(encoded: string): Promise<string | null> {
  const m = HASH_V1_RE.exec(encoded);
  if (!m) return null;
  return `scrypt2$${m[1]}$${m[2]}$${m[3]}$${m[4]}$${await sha256Hex(m[5])}`;
}

function kdfOf(stored: string): Kdf | null {
  const m = HASH_V2_RE.exec(stored) ?? HASH_V1_RE.exec(stored);
  if (!m) return null;
  return { n: Number(m[1]), r: Number(m[2]), p: Number(m[3]), salt: m[4], keylen: KDF_DEFAULT.keylen };
}

/** Constant-time check of a derived key against either stored form. */
async function proofMatches(stored: string, proof: string): Promise<boolean> {
  const v2 = HASH_V2_RE.exec(stored);
  if (v2) return timingSafeEqual(v2[5], await sha256Hex(proof));
  const v1 = HASH_V1_RE.exec(stored);
  if (v1) return timingSafeEqual(v1[5], proof);
  return false;
}

/** Stable fake parameters, so an unknown email looks the same as a real one. */
async function decoyKdf(env: Env, email: string): Promise<Kdf> {
  const salt = await sha256Base64Url(`kd-decoy-salt:${env.OPERATOR_TOKEN ?? ""}:${email}`, 16);
  // Same field order as kdfOf, so the JSON is byte-for-byte shaped like a real account's.
  return { n: KDF_DEFAULT.n, r: KDF_DEFAULT.r, p: KDF_DEFAULT.p, salt, keylen: KDF_DEFAULT.keylen };
}

async function failureCount(env: Env, key: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM auth_attempts WHERE key = ? AND at > datetime('now', ?)`,
  )
    .bind(key, `-${LOCKOUT_WINDOW_SECONDS} seconds`)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function isLocked(env: Env, email: string, ipKey: string): Promise<boolean> {
  const [byEmail, byNetwork] = await Promise.all([
    failureCount(env, `e:${await sha256Hex(email)}`),
    failureCount(env, `i:${ipKey}`),
  ]);
  return byEmail >= MAX_FAILS_PER_EMAIL || byNetwork >= MAX_FAILS_PER_NETWORK;
}

async function recordFailure(env: Env, email: string, ipKey: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO auth_attempts (key) VALUES (?)").bind(`e:${await sha256Hex(email)}`),
    env.DB.prepare("INSERT INTO auth_attempts (key) VALUES (?)").bind(`i:${ipKey}`),
    env.DB.prepare("DELETE FROM auth_attempts WHERE at < datetime('now', '-1 day')"),
  ]);
}

interface SessionInput {
  tokenHash: string;
  userAgent: string | null;
  ipHash: string | null;
}

function sessionInput(body: Record<string, unknown>): SessionInput | null {
  const tokenHash = str(body.token_hash, 64);
  if (!tokenHash || !HEX64_RE.test(tokenHash)) return null;
  return {
    tokenHash,
    userAgent: typeof body.user_agent === "string" ? body.user_agent.slice(0, 200) : null,
    ipHash: typeof body.ip_hash === "string" && HEX64_RE.test(body.ip_hash) ? body.ip_hash : null,
  };
}

function insertSession(env: Env, userId: string, session: SessionInput): D1PreparedStatement[] {
  return [
    env.DB.prepare(
      `INSERT INTO sessions (id, user_id, expires_at, user_agent, ip_hash)
       VALUES (?, ?, datetime('now', ?), ?, ?)`,
    ).bind(session.tokenHash, userId, `+${SESSION_ABSOLUTE_SECONDS} seconds`, session.userAgent, session.ipHash),
    env.DB.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").bind(userId),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at <= datetime('now')").bind(userId),
  ];
}

export async function handleAuthRoute(
  request: Request,
  env: Env,
  url: URL,
  requestId: string,
  cors: Record<string, string>,
  actor: Actor | null,
): Promise<Response | null> {
  if (!url.pathname.startsWith("/v1/auth/")) {
    return null;
  }
  const ctx: Ctx = { env, requestId, cors, actor };
  const route = `${request.method} ${url.pathname}`;

  switch (route) {
    case "GET /v1/auth/status":
      return status(ctx);
    case "POST /v1/auth/register":
      return register(request, ctx);
    case "POST /v1/auth/login/begin":
      return loginBegin(request, ctx);
    case "POST /v1/auth/login/finish":
      return loginFinish(request, ctx);
    case "POST /v1/auth/login/fail":
      return loginFail(request, ctx);
    case "POST /v1/auth/sessions/verify":
      return verifySession(request, ctx);
    case "POST /v1/auth/sessions/revoke":
      return revokeSession(request, ctx);
  }

  // Everything below acts for a signed-in account, identified by its session only.
  if (!ctx.actor) return fail(ctx, "UNAUTHORIZED", "Sign in to continue.", 401);
  const self = ctx.actor;
  switch (route) {
    case "POST /v1/auth/invites":
      return createInvite(request, ctx, self);
    case "POST /v1/auth/users/list":
      return listUsers(ctx, self);
    case "POST /v1/auth/users/status":
      return setUserStatus(request, ctx, self);
    case "POST /v1/auth/account/update":
      return updateAccount(request, ctx, self);
    default:
      return fail(ctx, "NOT_FOUND", "Endpoint not found.", 404);
  }
}

async function status(ctx: Ctx): Promise<Response> {
  const row = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>();
  return ok(ctx, { bootstrapped: (row?.n ?? 0) > 0 });
}

async function register(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, [
    "email",
    "password_hash",
    "invite_code",
    "bootstrap",
    "token_hash",
    "user_agent",
    "ip_hash",
  ]);
  if (!body) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);

  const email = normalizeEmail(body.email);
  if (!email) return fail(ctx, "VALIDATION_ERROR", "A valid email is required.", 422, "email");
  const encoded = str(body.password_hash, 512);
  const storedHash = encoded ? await toStoredHash(encoded) : null;
  if (!storedHash) return fail(ctx, "VALIDATION_ERROR", "Invalid credential payload.", 422, "password");
  const session = sessionInput(body);
  if (!session) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);

  const userId = crypto.randomUUID().replace(/-/g, "");

  if (body.bootstrap === true) {
    // First owner: inserted only while the table is still empty, atomically.
    const result = await ctx.env.DB.prepare(
      `INSERT INTO users (id, email, password_hash, role)
       SELECT ?, ?, ?, 'owner' WHERE NOT EXISTS (SELECT 1 FROM users)`,
    )
      .bind(userId, email, storedHash)
      .run();
    if (!result.meta.changes) {
      return fail(ctx, "ALREADY_BOOTSTRAPPED", "This workspace already has an owner.", 409);
    }
    await ctx.env.DB.batch(insertSession(ctx.env, userId, session));
    return ok(ctx, { user: { id: userId, email, role: "owner" } }, 201);
  }

  const inviteCode = str(body.invite_code, 128);
  if (!inviteCode) return fail(ctx, "INVITE_REQUIRED", "An invitation code is required.", 403, "invite_code");
  const codeHash = await sha256Hex(inviteCode.trim().toUpperCase());

  const invite = await ctx.env.DB.prepare(
    `SELECT code_hash FROM invites
     WHERE code_hash = ? AND used_at IS NULL AND expires_at > datetime('now')`,
  )
    .bind(codeHash)
    .first<{ code_hash: string }>();
  if (!invite) return fail(ctx, "INVITE_INVALID", "Invitation is invalid or expired.", 403, "invite_code");

  const existing = await ctx.env.DB.prepare("SELECT id FROM users WHERE email = ?")
    .bind(email)
    .first<{ id: string }>();
  if (existing) return fail(ctx, "EMAIL_TAKEN", "An account with this email already exists.", 409, "email");

  await ctx.env.DB.prepare(
    // No credit limit: runs spend the board's own Kiro plan.
    "INSERT INTO users (id, email, password_hash, role, monthly_credit_limit) VALUES (?, ?, ?, 'member', NULL)",
  )
    .bind(userId, email, storedHash)
    .run();

  const consumed = await ctx.env.DB.prepare(
    `UPDATE invites SET used_by = ?, used_at = datetime('now')
     WHERE code_hash = ? AND used_at IS NULL AND expires_at > datetime('now')`,
  )
    .bind(userId, codeHash)
    .run();
  if (!consumed.meta.changes) {
    await ctx.env.DB.prepare("DELETE FROM users WHERE id = ?").bind(userId).run();
    return fail(ctx, "INVITE_INVALID", "Invitation is invalid or expired.", 403, "invite_code");
  }
  await ctx.env.DB.batch(insertSession(ctx.env, userId, session));
  return ok(ctx, { user: { id: userId, email, role: "member" } }, 201);
}

/** Step 1: lockout state and the KDF parameters to derive the proof. Never returns a hash. */
async function loginBegin(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["email", "ip_key"]);
  const email = body ? normalizeEmail(body.email) : null;
  const ipKey = body ? str(body.ip_key, 64) : null;
  if (!body || !email || !ipKey || !HEX64_RE.test(ipKey)) {
    return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  }
  if (await isLocked(ctx.env, email, ipKey)) {
    return ok(ctx, { locked: true, kdf: null });
  }
  const user = await ctx.env.DB.prepare("SELECT password_hash FROM users WHERE email = ?")
    .bind(email)
    .first<{ password_hash: string }>();
  const kdf = (user && kdfOf(user.password_hash)) || (await decoyKdf(ctx.env, email));
  return ok(ctx, { locked: false, kdf });
}

/** Step 2: verify the proof here and, only on success, create the session. */
async function loginFinish(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["email", "ip_key", "proof", "token_hash", "user_agent", "ip_hash"]);
  const email = body ? normalizeEmail(body.email) : null;
  const ipKey = body ? str(body.ip_key, 64) : null;
  const proof = body ? str(body.proof, 256) : null;
  const session = body ? sessionInput(body) : null;
  if (!body || !email || !ipKey || !HEX64_RE.test(ipKey) || !proof || !PROOF_RE.test(proof) || !session) {
    return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  }
  if (await isLocked(ctx.env, email, ipKey)) {
    return fail(ctx, "AUTH_LOCKED", "Too many attempts. Try again in a few minutes.", 429);
  }

  const user = await ctx.env.DB.prepare(
    "SELECT id, email, password_hash, role, status FROM users WHERE email = ?",
  )
    .bind(email)
    .first<UserRow>();
  const valid = user ? await proofMatches(user.password_hash, proof) : false;
  if (!user || !valid || user.status !== "active") {
    await recordFailure(ctx.env, email, ipKey);
    return fail(ctx, "AUTH_INVALID", "Invalid email or password.", 401);
  }

  const statements = insertSession(ctx.env, user.id, session);
  statements.push(ctx.env.DB.prepare("DELETE FROM auth_attempts WHERE key = ?").bind(`e:${await sha256Hex(email)}`));
  if (!HASH_V2_RE.test(user.password_hash)) {
    const upgraded = await toStoredHash(user.password_hash);
    if (upgraded) {
      statements.push(ctx.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(upgraded, user.id));
    }
  }
  await ctx.env.DB.batch(statements);
  return ok(ctx, { user: { id: user.id, email: user.email, role: user.role } }, 201);
}

/** Records a failed attempt for flows that check a secret in the BFF (setup code, invites). */
async function loginFail(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["email", "ip_key"]);
  const email = body ? normalizeEmail(body.email) : null;
  const ipKey = body ? str(body.ip_key, 64) : null;
  if (!body || !email || !ipKey || !HEX64_RE.test(ipKey)) {
    return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  }
  await recordFailure(ctx.env, email, ipKey);
  return ok(ctx, { recorded: true });
}

async function verifySession(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["token_hash"]);
  const tokenHash = body ? str(body.token_hash, 64) : null;
  if (!tokenHash || !HEX64_RE.test(tokenHash)) {
    return fail(ctx, "UNAUTHORIZED", "Session is not valid.", 401);
  }
  const actor = await actorFromHash(ctx.env, tokenHash);
  if (!actor) return fail(ctx, "UNAUTHORIZED", "Session is not valid.", 401);
  return ok(ctx, { user: { id: actor.id, email: actor.email, role: actor.role } });
}

async function revokeSession(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["token_hash"]);
  const tokenHash = body ? str(body.token_hash, 64) : null;
  if (!tokenHash || !HEX64_RE.test(tokenHash)) {
    return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  }
  await ctx.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(tokenHash).run();
  return ok(ctx, { revoked: true });
}

async function createInvite(request: Request, ctx: Ctx, self: Actor): Promise<Response> {
  const body = await readBody(request, ["ttl_hours"]);
  if (!body) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  if (self.role !== "owner") return fail(ctx, "FORBIDDEN", "Only an owner can invite users.", 403);

  const ttl = typeof body.ttl_hours === "number" ? body.ttl_hours : 72;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > MAX_INVITE_TTL_HOURS) {
    return fail(ctx, "VALIDATION_ERROR", "ttl_hours is out of range.", 422, "ttl_hours");
  }

  const raw = randomToken(10).toUpperCase();
  const code = `KD-${raw.slice(0, 5)}-${raw.slice(5, 10)}-${raw.slice(10, 15)}-${raw.slice(15, 20)}`;
  await ctx.env.DB.prepare(
    "INSERT INTO invites (code_hash, created_by, expires_at) VALUES (?, ?, datetime('now', ?))",
  )
    .bind(await sha256Hex(code), self.id, `+${ttl} hours`)
    .run();
  return ok(ctx, { code, expires_in_hours: ttl }, 201);
}

async function listUsers(ctx: Ctx, self: Actor): Promise<Response> {
  if (self.role !== "owner") return fail(ctx, "FORBIDDEN", "Only an owner can list users.", 403);
  const result = await ctx.env.DB.prepare(
    `SELECT id, email, role, status, created_at, last_login_at, monthly_credit_limit,
            (SELECT COALESCE(SUM(credits), 0) FROM usage_events e
              WHERE e.user_id = users.id AND e.created_at >= strftime('%Y-%m-01 00:00:00', 'now')) AS month_credits
     FROM users ORDER BY created_at ASC LIMIT 200`,
  ).all();
  return ok(ctx, { users: result.results ?? [] });
}

/**
 * Change the signed-in account's email and/or password. Requires a proof of the current
 * password, checked here. A password change signs out every other session of the account.
 */
async function updateAccount(request: Request, ctx: Ctx, self: Actor): Promise<Response> {
  const body = await readBody(request, ["current_proof", "ip_key", "email", "password_hash"]);
  if (!body) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  const proof = str(body.current_proof, 256);
  const ipKey = str(body.ip_key, 64);
  if (!proof || !PROOF_RE.test(proof) || !ipKey || !HEX64_RE.test(ipKey)) {
    return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  }

  const email = body.email === undefined ? undefined : normalizeEmail(body.email);
  if (email === null) return fail(ctx, "VALIDATION_ERROR", "A valid email is required.", 422, "email");
  let storedHash: string | undefined;
  if (body.password_hash !== undefined) {
    const encoded = str(body.password_hash, 512);
    const converted = encoded ? await toStoredHash(encoded) : null;
    if (!converted) return fail(ctx, "VALIDATION_ERROR", "Invalid credential payload.", 422, "password");
    storedHash = converted;
  }
  if (email === undefined && storedHash === undefined) {
    return fail(ctx, "VALIDATION_ERROR", "Nothing to update.", 422);
  }

  if (await isLocked(ctx.env, self.email, ipKey)) {
    return fail(ctx, "AUTH_LOCKED", "Too many attempts. Try again in a few minutes.", 429);
  }
  const user = await ctx.env.DB.prepare("SELECT id, email, password_hash, role, status FROM users WHERE id = ?")
    .bind(self.id)
    .first<UserRow>();
  if (!user || user.status !== "active") return fail(ctx, "UNAUTHORIZED", "Account is not available.", 401);
  if (!(await proofMatches(user.password_hash, proof))) {
    await recordFailure(ctx.env, self.email, ipKey);
    return fail(ctx, "AUTH_INVALID", "Your current password is incorrect.", 403);
  }

  if (email !== undefined) {
    const taken = await ctx.env.DB.prepare("SELECT id FROM users WHERE email = ? AND id != ?")
      .bind(email, self.id)
      .first<{ id: string }>();
    if (taken) return fail(ctx, "EMAIL_TAKEN", "An account with this email already exists.", 409, "email");
  }

  const statements: D1PreparedStatement[] = [];
  if (email !== undefined) statements.push(ctx.env.DB.prepare("UPDATE users SET email = ? WHERE id = ?").bind(email, self.id));
  if (storedHash !== undefined) {
    statements.push(
      ctx.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(storedHash, self.id),
      ctx.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?").bind(self.id, self.sessionHash),
    );
  }
  await ctx.env.DB.batch(statements);

  const updated = await ctx.env.DB.prepare("SELECT id, email, role FROM users WHERE id = ?")
    .bind(self.id)
    .first<{ id: string; email: string; role: string }>();
  return ok(ctx, { user: updated });
}

async function setUserStatus(request: Request, ctx: Ctx, self: Actor): Promise<Response> {
  const body = await readBody(request, ["user_id", "status"]);
  const userId = body ? str(body.user_id, 64) : null;
  const next = body?.status;
  if (!body || !userId || !ID_RE.test(userId) || (next !== "active" && next !== "disabled")) {
    return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  }
  if (self.role !== "owner") {
    return fail(ctx, "FORBIDDEN", "Only an owner can change account status.", 403);
  }
  if (self.id === userId) {
    return fail(ctx, "FORBIDDEN", "You cannot change your own account status.", 403);
  }
  const target = await ctx.env.DB.prepare("SELECT role FROM users WHERE id = ?")
    .bind(userId)
    .first<{ role: string }>();
  if (!target) return fail(ctx, "NOT_FOUND", "User not found.", 404);
  if (target.role === "owner") return fail(ctx, "FORBIDDEN", "Owner accounts cannot be disabled.", 403);

  await ctx.env.DB.batch([
    ctx.env.DB.prepare("UPDATE users SET status = ? WHERE id = ?").bind(next, userId),
    ...(next === "disabled"
      ? [ctx.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId)]
      : []),
  ]);
  return ok(ctx, { user_id: userId, status: next });
}
