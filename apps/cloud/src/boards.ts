import { randomToken, sha256Hex } from "./crypto";
import type { Env } from "./env";
import { jsonError, jsonOk } from "./http";
import type { Actor } from "./session";

/**
 * Board (edge node) onboarding and access. Owners create a board and receive a short-lived
 * pairing code; the edge agent redeems it once over the public claim endpoint to obtain its
 * device token. Only the SHA-256 of the device token is stored.
 *
 * Owners see and use every board. Members see and use only boards an owner assigned to them.
 * The caller is always the session's account, never an id taken from the request body.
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
  actor: Actor | null,
): Promise<Response | null> {
  if (!url.pathname.startsWith("/v1/boards/")) return null;
  const ctx: Ctx = { env, requestId, cors };
  if (!actor) return fail(ctx, "UNAUTHORIZED", "Sign in to continue.", 401);

  const route = `${request.method} ${url.pathname}`;
  if (route === "POST /v1/boards/list") return list(ctx, actor);

  if (actor.role !== "owner") return fail(ctx, "FORBIDDEN", "Only an owner can manage boards.", 403);
  switch (route) {
    case "POST /v1/boards/create":
      return create(request, ctx, actor);
    case "POST /v1/boards/code":
      return regenerate(request, ctx);
    case "POST /v1/boards/remove":
      return remove(request, ctx);
    case "POST /v1/boards/members":
      return members(request, ctx);
    case "POST /v1/boards/assign":
      return assign(request, ctx);
    case "POST /v1/boards/claim":
      return claimRequest(request, ctx, actor);
    case "POST /v1/boards/nearby":
      return nearby(request, ctx);
    default:
      return fail(ctx, "NOT_FOUND", "Endpoint not found.", 404);
  }
}

async function list(ctx: Ctx, actor: Actor): Promise<Response> {
  const columns = `d.id, d.name, d.arch, d.last_seen_at, d.created_at,
            EXISTS (SELECT 1 FROM pairing_codes p WHERE p.device_id = d.id AND p.claimed_at IS NULL
                    AND p.expires_at > datetime('now')) AS pairing_open`;
  const query =
    actor.role === "owner"
      ? ctx.env.DB.prepare(`SELECT ${columns} FROM devices d ORDER BY d.created_at ASC LIMIT ${MAX_BOARDS}`)
      : ctx.env.DB.prepare(
          `SELECT ${columns} FROM devices d JOIN board_members m ON m.device_id = d.id
           WHERE m.user_id = ? ORDER BY d.created_at ASC LIMIT ${MAX_BOARDS}`,
        ).bind(actor.id);
  const result = await query.all<{
    id: string;
    name: string;
    arch: string;
    last_seen_at: string | null;
    created_at: string;
    pairing_open: number;
  }>();

  const boards = await Promise.all(
    (result.results ?? []).map(async (row) => ({ ...row, online: await isConnected(ctx.env, row.id) })),
  );
  return ok(ctx, { boards });
}

async function create(request: Request, ctx: Ctx, actor: Actor): Promise<Response> {
  const body = await readBody(request, ["name"]);
  const name = typeof body?.name === "string" ? body.name.replace(/\s+/g, " ").trim().slice(0, 64) : "";
  if (!body || name.length < 1) return fail(ctx, "VALIDATION_ERROR", "A board name is required.", 422, "name");
  const count = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM devices").first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_BOARDS) return fail(ctx, "BOARD_LIMIT", "Board limit reached.", 409);

  const deviceId = crypto.randomUUID().replace(/-/g, "");
  // The placeholder hash matches no real token until the agent claims the pairing code.
  const placeholder = await sha256Hex(`unclaimed:${randomToken(32)}`);
  await ctx.env.DB.prepare(
    "INSERT INTO devices (id, name, token_hash, status, created_by) VALUES (?, ?, ?, 'offline', ?)",
  )
    .bind(deviceId, name, placeholder, actor.id)
    .run();
  const code = await issueCode(ctx.env, deviceId);
  return ok(ctx, { board: { id: deviceId, name }, pairing: { code, expires_in_minutes: CODE_TTL_MINUTES } }, 201);
}

async function regenerate(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["device_id"]);
  const deviceId = body ? id(body.device_id) : null;
  if (!deviceId) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  const device = await ctx.env.DB.prepare("SELECT id FROM devices WHERE id = ?").bind(deviceId).first();
  if (!device) return fail(ctx, "NOT_FOUND", "Board not found.", 404);
  const code = await issueCode(ctx.env, deviceId);
  return ok(ctx, { pairing: { code, expires_in_minutes: CODE_TTL_MINUTES } }, 201);
}

async function remove(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["device_id"]);
  const deviceId = body ? id(body.device_id) : null;
  if (!deviceId) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  const result = await ctx.env.DB.batch([
    // Remember the board's token so that, when it connects again, the relay can tell it that the
    // owner removed it (BOARD_REMOVED). Only this record ever makes a board reset itself.
    ctx.env.DB.prepare(
      "INSERT OR IGNORE INTO revoked_devices (token_hash, device_id) SELECT token_hash, id FROM devices WHERE id = ? AND token_hash IS NOT NULL AND token_hash <> ''",
    ).bind(deviceId),
    ctx.env.DB.prepare("DELETE FROM pairing_codes WHERE device_id = ?").bind(deviceId),
    ctx.env.DB.prepare("DELETE FROM usage_ledger WHERE device_id = ?").bind(deviceId),
    ctx.env.DB.prepare("DELETE FROM board_members WHERE device_id = ?").bind(deviceId),
    ctx.env.DB.prepare("DELETE FROM devices WHERE id = ?").bind(deviceId),
  ]);
  if (!result[4].meta.changes) return fail(ctx, "NOT_FOUND", "Board not found.", 404);
  try {
    // Hang up on the board if it is still connected: it reconnects and learns BOARD_REMOVED.
    const relay = ctx.env.DEVICE_RELAY.get(ctx.env.DEVICE_RELAY.idFromName(deviceId));
    await relay.fetch("https://relay.internal/disconnect", { method: "POST" });
  } catch {
    // The removal stands; an offline board learns it on its next connection.
  }
  return ok(ctx, { removed: true });
}

/** Members assigned to a board (owners are implied and not listed). */
async function members(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["device_id"]);
  const deviceId = body ? id(body.device_id) : null;
  if (!deviceId) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  const device = await ctx.env.DB.prepare("SELECT id FROM devices WHERE id = ?").bind(deviceId).first();
  if (!device) return fail(ctx, "NOT_FOUND", "Board not found.", 404);
  const result = await ctx.env.DB.prepare("SELECT user_id FROM board_members WHERE device_id = ?")
    .bind(deviceId)
    .all<{ user_id: string }>();
  return ok(ctx, { user_ids: (result.results ?? []).map((row) => row.user_id) });
}

async function assign(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["device_id", "user_id", "assigned"]);
  const deviceId = body ? id(body.device_id) : null;
  const userId = body ? id(body.user_id) : null;
  if (!body || !deviceId || !userId || typeof body.assigned !== "boolean") {
    return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  }
  const [device, user] = await Promise.all([
    ctx.env.DB.prepare("SELECT id FROM devices WHERE id = ?").bind(deviceId).first(),
    ctx.env.DB.prepare("SELECT role FROM users WHERE id = ?").bind(userId).first<{ role: string }>(),
  ]);
  if (!device || !user) return fail(ctx, "NOT_FOUND", "Board or user not found.", 404);
  if (user.role === "owner") return fail(ctx, "VALIDATION_ERROR", "Owners already use every board.", 422, "user_id");

  await ctx.env.DB.prepare(
    body.assigned
      ? "INSERT OR IGNORE INTO board_members (device_id, user_id) VALUES (?, ?)"
      : "DELETE FROM board_members WHERE device_id = ? AND user_id = ?",
  )
    .bind(deviceId, userId)
    .run();
  return ok(ctx, { device_id: deviceId, user_id: userId, assigned: body.assigned });
}

// ---------- Board-initiated pairing (USB onboarding) ----------

const PAIR_REQUEST_TTL_MINUTES = 10;
const MAX_PAIR_STARTS_PER_WINDOW = 20;
const PAIR_CODE_RE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

function newPairRequestCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/** Normalise an IP to the network it stands for: the IPv4 address itself, or the IPv6 /64. */
export function networkOf(ip: string): string | null {
  const value = ip.trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
  const v4 = mapped ? mapped[1] : value;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) {
    return v4.split(".").every((part) => Number(part) <= 255) ? `v4:${v4}` : null;
  }
  if (!/^[0-9a-f:]{2,39}$/.test(value) || (value.match(/::/g) ?? []).length > 1) return null;
  const [head, tail] = value.includes("::") ? value.split("::") : [value, ""];
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (!value.includes("::") && missing !== 0)) return null;
  const groups = [...left, ...Array(missing).fill("0"), ...right];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return `v6:${groups.slice(0, 4).map((g) => g.padStart(4, "0")).join(":")}`;
}

async function netKey(ip: string | null): Promise<string | null> {
  const network = ip ? networkOf(ip) : null;
  return network ? sha256Hex(`net:${network}`) : null;
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim().slice(0, max);
  return text.length ? text : null;
}

/**
 * Public, called by an unpaired board. Returns a short code to show the owner and a poll token.
 * The code is worthless on its own: only a signed-in owner can confirm it, and the device token
 * is handed out only to whoever holds the poll token.
 */
export async function handlePairStart(
  request: Request,
  env: Env,
  requestId: string,
  cors: Record<string, string>,
): Promise<Response> {
  const ctx: Ctx = { env, requestId, cors };
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  const key = `ps:${await sha256Hex(ip)}`;
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM auth_attempts WHERE key = ? AND at > datetime('now', ?)")
    .bind(key, `-${CLAIM_WINDOW_SECONDS} seconds`)
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= MAX_PAIR_STARTS_PER_WINDOW) {
    return fail(ctx, "RATE_LIMITED", "Too many pairing requests. Try again later.", 429);
  }

  const body = await readBody(request, ["name", "hostname", "arch"]);
  if (!body) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  const name = cleanText(body.name, 64) ?? cleanText(body.hostname, 64) ?? "Board";
  const hostname = cleanText(body.hostname, 120);
  const arch = typeof body.arch === "string" && /^[A-Za-z0-9_.-]{1,24}$/.test(body.arch) ? body.arch : null;

  const code = newPairRequestCode();
  const pollToken = randomToken(32);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO auth_attempts (key) VALUES (?)").bind(key),
    env.DB.prepare("DELETE FROM pair_requests WHERE expires_at < datetime('now', '-1 hour')"),
    env.DB.prepare(
      "INSERT INTO pair_requests (code, poll_hash, name, hostname, arch, expires_at, net_key) VALUES (?, ?, ?, ?, ?, datetime('now', ?), ?)",
    ).bind(
      code,
      await sha256Hex(pollToken),
      name,
      hostname,
      arch,
      `+${PAIR_REQUEST_TTL_MINUTES} minutes`,
      await netKey(request.headers.get("cf-connecting-ip")),
    ),
  ]);
  return ok(ctx, { code, poll_token: pollToken, expires_in: PAIR_REQUEST_TTL_MINUTES * 60 }, 201);
}

/** Public, called by the board every few seconds until an owner confirms its code. */
export async function handlePairPoll(
  request: Request,
  env: Env,
  requestId: string,
  cors: Record<string, string>,
): Promise<Response> {
  const ctx: Ctx = { env, requestId, cors };
  const body = await readBody(request, ["poll_token"]);
  const pollToken = typeof body?.poll_token === "string" && /^[a-f0-9]{64}$/.test(body.poll_token) ? body.poll_token : null;
  if (!pollToken) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);

  const row = await env.DB.prepare(
    "SELECT code, device_id, expires_at > datetime('now') AS live FROM pair_requests WHERE poll_hash = ?",
  )
    .bind(await sha256Hex(pollToken))
    .first<{ code: string; device_id: string | null; live: number }>();
  if (!row) return fail(ctx, "PAIRING_UNKNOWN", "Pairing request not found.", 404);
  if (!row.device_id) {
    if (!row.live) return fail(ctx, "PAIRING_EXPIRED", "The pairing code expired.", 410);
    return ok(ctx, { status: "pending" });
  }

  // Confirmed: hand out the device token exactly once.
  const token = randomToken(32);
  await env.DB.batch([
    env.DB.prepare("UPDATE devices SET token_hash = ?, status = 'offline' WHERE id = ?").bind(await sha256Hex(token), row.device_id),
    env.DB.prepare("DELETE FROM pair_requests WHERE code = ?").bind(row.code),
  ]);
  return ok(ctx, { status: "paired", device_id: row.device_id, device_token: token });
}

/**
 * Unpaired boards that announced themselves from the owner's own network (the BFF passes the
 * browser's IP). Lets the wizard find a board without the browser reaching it directly.
 */
async function nearby(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["client_ip"]);
  const key = await netKey(typeof body?.client_ip === "string" ? body.client_ip : null);
  if (!body || !key) return ok(ctx, { boards: [] });
  const result = await ctx.env.DB.prepare(
    `SELECT code, name, hostname, arch,
            CAST((julianday(expires_at) - julianday('now')) * 86400 AS INTEGER) AS expires_in
     FROM pair_requests
     WHERE net_key = ? AND device_id IS NULL AND expires_at > datetime('now')
     ORDER BY created_at DESC LIMIT 10`,
  )
    .bind(key)
    .all<{ code: string; name: string; hostname: string | null; arch: string | null; expires_in: number }>();
  // One entry per board: a board that re-announced keeps only its newest code.
  const seen = new Set<string>();
  const boards = (result.results ?? []).filter((row) => {
    const id = `${row.hostname ?? ""}|${row.arch ?? ""}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return ok(ctx, { boards });
}

/** Owner confirms the code a board showed on the USB setup page; the board becomes theirs. */
async function claimRequest(request: Request, ctx: Ctx, actor: Actor): Promise<Response> {
  const body = await readBody(request, ["code", "name"]);
  const code = typeof body?.code === "string" ? body.code.trim().toUpperCase() : "";
  const chosenName = cleanText(body?.name, 64);
  if (!PAIR_CODE_RE.test(code)) return fail(ctx, "VALIDATION_ERROR", "Enter the code the board shows.", 422, "code");
  const count = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM devices").first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_BOARDS) return fail(ctx, "BOARD_LIMIT", "Board limit reached.", 409);

  const deviceId = crypto.randomUUID().replace(/-/g, "");
  const placeholder = await sha256Hex(`unclaimed:${randomToken(32)}`);
  // One transaction: the device is only created if this call is the one that claimed the code.
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `UPDATE pair_requests SET device_id = ?, claimed_by = ?
       WHERE code = ? AND device_id IS NULL AND expires_at > datetime('now')`,
    ).bind(deviceId, actor.id, code),
    ctx.env.DB.prepare(
      `INSERT INTO devices (id, name, arch, token_hash, status, created_by)
       SELECT ?, COALESCE(?, name), COALESCE(arch, 'unknown'), ?, 'offline', ? FROM pair_requests WHERE code = ? AND device_id = ?`,
    ).bind(deviceId, chosenName, placeholder, actor.id, code, deviceId),
  ]);
  const device = await ctx.env.DB.prepare("SELECT id, name FROM devices WHERE id = ?")
    .bind(deviceId)
    .first<{ id: string; name: string }>();
  if (!device) return fail(ctx, "PAIRING_INVALID", "That code is invalid or expired. Check the board's code and retry.", 404, "code");
  return ok(ctx, { board: device }, 201);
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
