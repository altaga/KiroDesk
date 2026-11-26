import { randomToken, sha256Hex } from "./crypto";
import type { Env } from "./env";
import { jsonError, jsonOk } from "./http";

/**
 * Board (edge node) onboarding. Owners create a board and receive a short-lived pairing code;
 * the edge agent redeems it once over the public claim endpoint to obtain its device token.
 * Only the SHA-256 of the device token is stored.
 */

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
const CODE_TTL_MINUTES = 15;
const CLAIM_WINDOW_SECONDS = 15 * 60;
const MAX_CLAIM_FAILURES = 10;
const MAX_BOARDS = 50;

type Ctx = { env: Env; requestId: string; cors: Record<string, string> };

function fail(ctx: Ctx, code: string, message: string, status: number, field?: string): Response {
  return jsonError(code, message, ctx.requestId, status, { field: field ?? null, headers: ctx.cors });
}
function ok(ctx: Ctx, data: unknown, status = 200): Response {
  return jsonOk(data, ctx.requestId, ctx.cors, status);
}

async function readBody(request: Request, allowed: readonly string[]): Promise<Record<string, unknown> | null> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const body = parsed as Record<string, unknown>;
  return Object.keys(body).every((key) => allowed.includes(key)) ? body : null;
}

function id(value: unknown): string | null {
  return typeof value === "string" && ID_RE.test(value) ? value : null;
}

function newPairingCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
  return `KD-${chars.slice(0, 4)}-${chars.slice(4)}`;
}

async function requireActiveOwner(env: Env, actorId: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT role, status FROM users WHERE id = ?")
    .bind(actorId)
    .first<{ role: string; status: string }>();
  return row?.role === "owner" && row.status === "active";
}

async function issueCode(env: Env, deviceId: string): Promise<string> {
  const code = newPairingCode();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM pairing_codes WHERE device_id = ? AND claimed_at IS NULL").bind(deviceId),
    env.DB.prepare("INSERT INTO pairing_codes (code, device_id, expires_at) VALUES (?, ?, datetime('now', ?))").bind(
      code,
      deviceId,
      `+${CODE_TTL_MINUTES} minutes`,
    ),
  ]);
  return code;
}

async function isConnected(env: Env, deviceId: string): Promise<boolean> {
  try {
    const stub = env.DEVICE_RELAY.get(env.DEVICE_RELAY.idFromName(deviceId));
    const res = await stub.fetch("https://relay.internal/status");
    const body = (await res.json()) as { connected?: boolean };
    return body.connected === true;
  } catch {
    return false;
  }
}

export async function handleBoardRoute(
  request: Request,
  env: Env,
  url: URL,
  requestId: string,
  cors: Record<string, string>,
): Promise<Response | null> {
  if (!url.pathname.startsWith("/v1/boards/")) return null;
  const ctx: Ctx = { env, requestId, cors };

  switch (`${request.method} ${url.pathname}`) {
    case "POST /v1/boards/list":
      return list(ctx);
    case "POST /v1/boards/create":
      return create(request, ctx);
    case "POST /v1/boards/code":
      return regenerate(request, ctx);
    case "POST /v1/boards/remove":
      return remove(request, ctx);
    default:
      return fail(ctx, "NOT_FOUND", "Endpoint not found.", 404);
  }
}

async function list(ctx: Ctx): Promise<Response> {
  const result = await ctx.env.DB.prepare(
    `SELECT id, name, arch, last_seen_at, created_at,
            EXISTS (SELECT 1 FROM pairing_codes p WHERE p.device_id = devices.id AND p.claimed_at IS NULL
                    AND p.expires_at > datetime('now')) AS pairing_open
     FROM devices ORDER BY created_at ASC LIMIT ${MAX_BOARDS}`,
  ).all<{ id: string; name: string; arch: string; last_seen_at: string | null; created_at: string; pairing_open: number }>();

  const boards = await Promise.all(
    (result.results ?? []).map(async (row) => ({ ...row, online: await isConnected(ctx.env, row.id) })),
  );
  return ok(ctx, { boards });
}

async function create(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["actor_id", "name"]);
  const actorId = body ? id(body.actor_id) : null;
  const name = typeof body?.name === "string" ? body.name.replace(/\s+/g, " ").trim().slice(0, 64) : "";
  if (!body || !actorId || name.length < 1) return fail(ctx, "VALIDATION_ERROR", "A board name is required.", 422, "name");
  if (!(await requireActiveOwner(ctx.env, actorId))) {
    return fail(ctx, "FORBIDDEN", "Only an owner can add boards.", 403);
  }
  const count = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM devices").first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_BOARDS) return fail(ctx, "BOARD_LIMIT", "Board limit reached.", 409);

  const deviceId = crypto.randomUUID().replace(/-/g, "");
  // The placeholder hash matches no real token until the agent claims the pairing code.
  const placeholder = await sha256Hex(`unclaimed:${randomToken(32)}`);
  await ctx.env.DB.prepare(
    "INSERT INTO devices (id, name, token_hash, status, created_by) VALUES (?, ?, ?, 'offline', ?)",
  )
    .bind(deviceId, name, placeholder, actorId)
    .run();
  const code = await issueCode(ctx.env, deviceId);
  return ok(ctx, { board: { id: deviceId, name }, pairing: { code, expires_in_minutes: CODE_TTL_MINUTES } }, 201);
}

async function regenerate(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["actor_id", "device_id"]);
  const actorId = body ? id(body.actor_id) : null;
  const deviceId = body ? id(body.device_id) : null;
  if (!actorId || !deviceId) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  if (!(await requireActiveOwner(ctx.env, actorId))) return fail(ctx, "FORBIDDEN", "Only an owner can pair boards.", 403);
  const device = await ctx.env.DB.prepare("SELECT id FROM devices WHERE id = ?").bind(deviceId).first();
  if (!device) return fail(ctx, "NOT_FOUND", "Board not found.", 404);
  const code = await issueCode(ctx.env, deviceId);
  return ok(ctx, { pairing: { code, expires_in_minutes: CODE_TTL_MINUTES } }, 201);
}

async function remove(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["actor_id", "device_id"]);
  const actorId = body ? id(body.actor_id) : null;
  const deviceId = body ? id(body.device_id) : null;
  if (!actorId || !deviceId) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  if (!(await requireActiveOwner(ctx.env, actorId))) return fail(ctx, "FORBIDDEN", "Only an owner can remove boards.", 403);
  const result = await ctx.env.DB.batch([
    ctx.env.DB.prepare("DELETE FROM pairing_codes WHERE device_id = ?").bind(deviceId),
    ctx.env.DB.prepare("DELETE FROM usage_ledger WHERE device_id = ?").bind(deviceId),
    ctx.env.DB.prepare("DELETE FROM devices WHERE id = ?").bind(deviceId),
  ]);
  if (!result[2].meta.changes) return fail(ctx, "NOT_FOUND", "Board not found.", 404);
  return ok(ctx, { removed: true });
}

/**
 * Public endpoint called by the edge agent. Not behind the operator token: the pairing code is
 * the credential (40 bits, 15 minutes, single use) and attempts are throttled per network.
 */
export async function handlePairingClaim(
  request: Request,
  env: Env,
  requestId: string,
  cors: Record<string, string>,
): Promise<Response> {
  const ctx: Ctx = { env, requestId, cors };
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  const key = `p:${await sha256Hex(ip)}`;

  const failures = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM auth_attempts WHERE key = ? AND at > datetime('now', ?)",
  )
    .bind(key, `-${CLAIM_WINDOW_SECONDS} seconds`)
    .first<{ n: number }>();
  if ((failures?.n ?? 0) >= MAX_CLAIM_FAILURES) {
    return fail(ctx, "RATE_LIMITED", "Too many attempts. Try again later.", 429);
  }

  const invalid = async (): Promise<Response> => {
    await env.DB.prepare("INSERT INTO auth_attempts (key) VALUES (?)").bind(key).run();
    return fail(ctx, "PAIRING_INVALID", "Pairing code is invalid or expired.", 404);
  };

  const body = await readBody(request, ["code", "name", "arch"]);
  const code = typeof body?.code === "string" ? body.code.trim().toUpperCase() : "";
  if (!body || !/^KD-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) return invalid();

  // Atomically consume the code so concurrent claims cannot both succeed.
  const consumed = await env.DB.prepare(
    `UPDATE pairing_codes SET claimed_at = datetime('now')
     WHERE code = ? AND claimed_at IS NULL AND expires_at > datetime('now')`,
  )
    .bind(code)
    .run();
  if (!consumed.meta.changes) return invalid();

  const pairing = await env.DB.prepare("SELECT device_id FROM pairing_codes WHERE code = ?")
    .bind(code)
    .first<{ device_id: string }>();
  if (!pairing) return invalid();

  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const arch = typeof body.arch === "string" && /^[A-Za-z0-9_.-]{1,24}$/.test(body.arch) ? body.arch : null;
  await env.DB.prepare("UPDATE devices SET token_hash = ?, status = 'offline', arch = COALESCE(?, arch) WHERE id = ?")
    .bind(tokenHash, arch, pairing.device_id)
    .run();
  return ok(ctx, { device_id: pairing.device_id, device_token: token }, 201);
}
