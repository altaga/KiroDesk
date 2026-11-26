import { randomToken, sha256Hex } from "./crypto";
import type { Env } from "./env";
import { jsonError, jsonOk } from "./http";

/**
 * Account store for the operator cockpit. Every route here is internal: the Worker only
 * reaches this code after the BFF presented the service bearer token. Passwords arrive
 * already hashed (scrypt, computed in the BFF); session tokens arrive as SHA-256 hashes.
 */

const SESSION_ABSOLUTE_SECONDS = 7 * 24 * 3600;
const SESSION_IDLE_SECONDS = 24 * 3600;
const LOCKOUT_WINDOW_SECONDS = 15 * 60;
const MAX_FAILS_PER_EMAIL = 5;
const MAX_FAILS_PER_NETWORK = 30;
const MAX_INVITE_TTL_HOURS = 24 * 14;

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;
const HASH_RE = /^scrypt\$\d{4,7}\$\d{1,2}\$\d{1,2}\$[A-Za-z0-9+/=_-]{16,128}\$[A-Za-z0-9+/=_-]{32,256}$/;
const HEX64_RE = /^[a-f0-9]{64}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

type Ctx = { env: Env; requestId: string; cors: Record<string, string> };

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: "owner" | "member";
  status: "active" | "disabled";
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

async function failureCount(env: Env, key: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM auth_attempts WHERE key = ? AND at > datetime('now', ?)`,
  )
    .bind(key, `-${LOCKOUT_WINDOW_SECONDS} seconds`)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function requireActiveOwner(env: Env, actorId: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT role, status FROM users WHERE id = ?")
    .bind(actorId)
    .first<{ role: string; status: string }>();
  return row?.role === "owner" && row.status === "active";
}

export async function handleAuthRoute(
  request: Request,
  env: Env,
  url: URL,
  requestId: string,
  cors: Record<string, string>,
): Promise<Response | null> {
  if (!url.pathname.startsWith("/v1/auth/")) {
    return null;
  }
  const ctx: Ctx = { env, requestId, cors };
  const route = `${request.method} ${url.pathname}`;

  switch (route) {
    case "GET /v1/auth/status":
      return status(ctx);
    case "POST /v1/auth/register":
      return register(request, ctx);
    case "POST /v1/auth/login/begin":
      return loginBegin(request, ctx);
    case "POST /v1/auth/login/fail":
      return loginFail(request, ctx);
    case "POST /v1/auth/sessions":
      return createSession(request, ctx);
    case "POST /v1/auth/sessions/verify":
      return verifySession(request, ctx);
    case "POST /v1/auth/sessions/revoke":
      return revokeSession(request, ctx);
    case "POST /v1/auth/invites":
      return createInvite(request, ctx);
    case "POST /v1/auth/users/list":
      return listUsers(request, ctx);
    case "POST /v1/auth/users/status":
      return setUserStatus(request, ctx);
    case "POST /v1/auth/account/update":
      return updateAccount(request, ctx);
    default:
      return fail(ctx, "NOT_FOUND", "Endpoint not found.", 404);
  }
}

async function status(ctx: Ctx): Promise<Response> {
  const row = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>();
  return ok(ctx, { bootstrapped: (row?.n ?? 0) > 0 });
}

async function register(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["email", "password_hash", "invite_code", "bootstrap"]);
  if (!body) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);

  const email = normalizeEmail(body.email);
  if (!email) return fail(ctx, "VALIDATION_ERROR", "A valid email is required.", 422, "email");
  const passwordHash = str(body.password_hash, 512);
  if (!passwordHash || !HASH_RE.test(passwordHash)) {
    return fail(ctx, "VALIDATION_ERROR", "Invalid credential payload.", 422, "password");
  }

  const userId = crypto.randomUUID().replace(/-/g, "");

  if (body.bootstrap === true) {
    // First owner: inserted only while the table is still empty, atomically.
    const result = await ctx.env.DB.prepare(
      `INSERT INTO users (id, email, password_hash, role)
       SELECT ?, ?, ?, 'owner' WHERE NOT EXISTS (SELECT 1 FROM users)`,
    )
      .bind(userId, email, passwordHash)
      .run();
    if (!result.meta.changes) {
      return fail(ctx, "ALREADY_BOOTSTRAPPED", "This workspace already has an owner.", 409);
    }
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
    "INSERT INTO users (id, email, password_hash, role, monthly_credit_limit) VALUES (?, ?, ?, 'member', 10)",
  )
    .bind(userId, email, passwordHash)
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
  return ok(ctx, { user: { id: userId, email, role: "member" } }, 201);
}

async function loginBegin(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["email", "ip_key"]);
  const email = body ? normalizeEmail(body.email) : null;
  const ipKey = body ? str(body.ip_key, 64) : null;
  if (!body || !email || !ipKey || !HEX64_RE.test(ipKey)) {
    return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  }

  const emailKey = `e:${await sha256Hex(email)}`;
  const [byEmail, byNetwork] = await Promise.all([
    failureCount(ctx.env, emailKey),
    failureCount(ctx.env, `i:${ipKey}`),
  ]);
  if (byEmail >= MAX_FAILS_PER_EMAIL || byNetwork >= MAX_FAILS_PER_NETWORK) {
    return ok(ctx, { locked: true, user: null });
  }

  const user = await ctx.env.DB.prepare(
    "SELECT id, email, password_hash, role, status FROM users WHERE email = ?",
  )
    .bind(email)
    .first<UserRow>();
  return ok(ctx, {
    locked: false,
    user: user
      ? { id: user.id, password_hash: user.password_hash, status: user.status, role: user.role }
      : null,
  });
}

async function loginFail(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["email", "ip_key"]);
  const email = body ? normalizeEmail(body.email) : null;
  const ipKey = body ? str(body.ip_key, 64) : null;
  if (!body || !email || !ipKey || !HEX64_RE.test(ipKey)) {
    return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  }
  const emailKey = `e:${await sha256Hex(email)}`;
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("INSERT INTO auth_attempts (key) VALUES (?)").bind(emailKey),
    ctx.env.DB.prepare("INSERT INTO auth_attempts (key) VALUES (?)").bind(`i:${ipKey}`),
    ctx.env.DB.prepare("DELETE FROM auth_attempts WHERE at < datetime('now', '-1 day')"),
  ]);
  return ok(ctx, { recorded: true });
}

async function createSession(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["user_id", "token_hash", "user_agent", "ip_hash"]);
  const userId = body ? str(body.user_id, 64) : null;
  const tokenHash = body ? str(body.token_hash, 64) : null;
  if (!body || !userId || !ID_RE.test(userId) || !tokenHash || !HEX64_RE.test(tokenHash)) {
    return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  }
  const userAgent = typeof body.user_agent === "string" ? body.user_agent.slice(0, 200) : null;
  const ipHash = typeof body.ip_hash === "string" && HEX64_RE.test(body.ip_hash) ? body.ip_hash : null;

  const user = await ctx.env.DB.prepare("SELECT id, email, status FROM users WHERE id = ?")
    .bind(userId)
    .first<{ id: string; email: string; status: string }>();
  if (!user || user.status !== "active") {
    return fail(ctx, "UNAUTHORIZED", "Account is not available.", 401);
  }

  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `INSERT INTO sessions (id, user_id, expires_at, user_agent, ip_hash)
       VALUES (?, ?, datetime('now', ?), ?, ?)`,
    ).bind(tokenHash, userId, `+${SESSION_ABSOLUTE_SECONDS} seconds`, userAgent, ipHash),
    ctx.env.DB.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").bind(userId),
    ctx.env.DB.prepare("DELETE FROM auth_attempts WHERE key = ?").bind(`e:${await sha256Hex(user.email)}`),
    ctx.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at <= datetime('now')").bind(userId),
  ]);
  return ok(ctx, { expires_in: SESSION_ABSOLUTE_SECONDS }, 201);
}

async function verifySession(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["token_hash"]);
  const tokenHash = body ? str(body.token_hash, 64) : null;
  if (!tokenHash || !HEX64_RE.test(tokenHash)) {
    return fail(ctx, "UNAUTHORIZED", "Session is not valid.", 401);
  }

  const row = await ctx.env.DB.prepare(
    `SELECT u.id AS id, u.email AS email, u.role AS role
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND u.status = 'active'
       AND s.expires_at > datetime('now')
       AND s.last_seen_at > datetime('now', ?)`,
  )
    .bind(tokenHash, `-${SESSION_IDLE_SECONDS} seconds`)
    .first<{ id: string; email: string; role: string }>();
  if (!row) return fail(ctx, "UNAUTHORIZED", "Session is not valid.", 401);

  await ctx.env.DB.prepare(
    "UPDATE sessions SET last_seen_at = datetime('now') WHERE id = ? AND last_seen_at < datetime('now', '-60 seconds')",
  )
    .bind(tokenHash)
    .run();
  return ok(ctx, { user: { id: row.id, email: row.email, role: row.role } });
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

async function createInvite(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["actor_id", "ttl_hours"]);
  const actorId = body ? str(body.actor_id, 64) : null;
  if (!body || !actorId || !ID_RE.test(actorId)) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  if (!(await requireActiveOwner(ctx.env, actorId))) {
    return fail(ctx, "FORBIDDEN", "Only an owner can invite users.", 403);
  }

  const ttl = typeof body.ttl_hours === "number" ? body.ttl_hours : 72;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > MAX_INVITE_TTL_HOURS) {
    return fail(ctx, "VALIDATION_ERROR", "ttl_hours is out of range.", 422, "ttl_hours");
  }

  const raw = randomToken(10).toUpperCase();
  const code = `KD-${raw.slice(0, 5)}-${raw.slice(5, 10)}-${raw.slice(10, 15)}-${raw.slice(15, 20)}`;
  await ctx.env.DB.prepare(
    "INSERT INTO invites (code_hash, created_by, expires_at) VALUES (?, ?, datetime('now', ?))",
  )
    .bind(await sha256Hex(code), actorId, `+${ttl} hours`)
    .run();
  return ok(ctx, { code, expires_in_hours: ttl }, 201);
}

async function listUsers(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["actor_id"]);
  const actorId = body ? str(body.actor_id, 64) : null;
  if (!actorId || !ID_RE.test(actorId)) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  if (!(await requireActiveOwner(ctx.env, actorId))) {
    return fail(ctx, "FORBIDDEN", "Only an owner can list users.", 403);
  }
  const result = await ctx.env.DB.prepare(
    `SELECT id, email, role, status, created_at, last_login_at, monthly_credit_limit,
            (SELECT COALESCE(SUM(credits), 0) FROM usage_events e
              WHERE e.user_id = users.id AND e.created_at >= strftime('%Y-%m-01 00:00:00', 'now')) AS month_credits
     FROM users ORDER BY created_at ASC LIMIT 200`,
  ).all();
  return ok(ctx, { users: result.results ?? [] });
}

/**
 * Change an account's email and/or password hash. The BFF has already verified the current
 * password. A password change signs out every other session of the account.
 */
async function updateAccount(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["user_id", "email", "password_hash", "keep_token_hash"]);
  const userId = body ? str(body.user_id, 64) : null;
  if (!body || !userId || !ID_RE.test(userId)) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);

  const email = body.email === undefined ? undefined : normalizeEmail(body.email);
  if (email === null) return fail(ctx, "VALIDATION_ERROR", "A valid email is required.", 422, "email");
  const passwordHash = body.password_hash === undefined ? undefined : str(body.password_hash, 512);
  if (passwordHash !== undefined && (!passwordHash || !HASH_RE.test(passwordHash))) {
    return fail(ctx, "VALIDATION_ERROR", "Invalid credential payload.", 422, "password");
  }
  if (email === undefined && passwordHash === undefined) {
    return fail(ctx, "VALIDATION_ERROR", "Nothing to update.", 422);
  }
  const keepHash = typeof body.keep_token_hash === "string" && HEX64_RE.test(body.keep_token_hash) ? body.keep_token_hash : "";

  const user = await ctx.env.DB.prepare("SELECT id, role, status FROM users WHERE id = ?")
    .bind(userId)
    .first<{ id: string; role: string; status: string }>();
  if (!user || user.status !== "active") return fail(ctx, "UNAUTHORIZED", "Account is not available.", 401);

  if (email !== undefined) {
    const taken = await ctx.env.DB.prepare("SELECT id FROM users WHERE email = ? AND id != ?")
      .bind(email, userId)
      .first<{ id: string }>();
    if (taken) return fail(ctx, "EMAIL_TAKEN", "An account with this email already exists.", 409, "email");
  }

  const statements: D1PreparedStatement[] = [];
  if (email !== undefined) statements.push(ctx.env.DB.prepare("UPDATE users SET email = ? WHERE id = ?").bind(email, userId));
  if (passwordHash !== undefined) {
    statements.push(
      ctx.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(passwordHash, userId),
      ctx.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?").bind(userId, keepHash),
    );
  }
  await ctx.env.DB.batch(statements);

  const updated = await ctx.env.DB.prepare("SELECT id, email, role FROM users WHERE id = ?")
    .bind(userId)
    .first<{ id: string; email: string; role: string }>();
  return ok(ctx, { user: updated });
}

async function setUserStatus(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["actor_id", "user_id", "status"]);
  const actorId = body ? str(body.actor_id, 64) : null;
  const userId = body ? str(body.user_id, 64) : null;
  const next = body?.status;
  if (
    !body || !actorId || !userId || !ID_RE.test(actorId) || !ID_RE.test(userId) ||
    (next !== "active" && next !== "disabled")
  ) {
    return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  }
  if (!(await requireActiveOwner(ctx.env, actorId))) {
    return fail(ctx, "FORBIDDEN", "Only an owner can change account status.", 403);
  }
  if (actorId === userId) {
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
