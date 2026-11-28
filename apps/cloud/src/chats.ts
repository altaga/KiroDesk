import type { Env } from "./env";
import { jsonError, jsonOk } from "./http";
import { type Actor, canUseBoard } from "./session";

/**
 * Chat history and per-user usage. Internal routes only: the BFF has already authenticated the
 * session; the account comes from that session, never from the body. Every query is scoped by it (BOLA), and a chat that
 * belongs to someone else is indistinguishable from one that does not exist.
 */

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SESSION_RE = /^[A-Za-z0-9_-]{1,80}$/;
const NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_TURNS_PER_CHAT = 500;
const MAX_CONTENT = 20_000;
const MAX_EVENTS_JSON = 32_000;
const MAX_CREDITS_PER_EVENT = 100;

type Ctx = { env: Env; requestId: string; cors: Record<string, string>; userId: string; actor: Actor };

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

function cleanTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const title = value.replace(/\s+/g, " ").trim().slice(0, 80);
  return title.length > 0 ? title : null;
}

/** Catalog server names for a chat, stored as a JSON array. undefined = field absent, null = invalid. */
function parseServers(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return "[]";
  if (!Array.isArray(value) || value.length > 8) return null;
  if (!value.every((item) => typeof item === "string" && ID_RE.test(item))) return null;
  return JSON.stringify([...new Set(value as string[])]);
}

/** Project id on a board: "default" or a slug. undefined/null = unset, false = invalid. */
function projectId(value: unknown): string | null | false {
  if (value === undefined || value === null) return null;
  return typeof value === "string" && /^(default|[a-z0-9][a-z0-9-]{1,39})$/.test(value) ? value : false;
}

function optionalName(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return typeof value === "string" && NAME_RE.test(value) ? value : undefined;
}

async function ownsChat(env: Env, userId: string, chatId: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT 1 AS x FROM chats WHERE id = ? AND user_id = ?")
    .bind(chatId, userId)
    .first<{ x: number }>();
  return row !== null;
}

export async function handleChatRoute(
  request: Request,
  env: Env,
  url: URL,
  requestId: string,
  cors: Record<string, string>,
  actor: Actor | null,
): Promise<Response | null> {
  if (!url.pathname.startsWith("/v1/chats/") && !url.pathname.startsWith("/v1/usage/")) return null;
  if (!actor) return jsonError("UNAUTHORIZED", "Sign in to continue.", requestId, 401, { headers: cors });
  const ctx: Ctx = { env, requestId, cors, userId: actor.id, actor };

  switch (`${request.method} ${url.pathname}`) {
    case "POST /v1/chats/list":
      return list(request, ctx);
    case "POST /v1/chats/create":
      return create(request, ctx);
    case "POST /v1/chats/get":
      return get(request, ctx);
    case "POST /v1/chats/update":
      return update(request, ctx);
    case "POST /v1/chats/delete":
      return remove(request, ctx);
    case "POST /v1/chats/turns":
      return appendTurns(request, ctx);
    case "POST /v1/usage/check":
      return usageCheck(request, ctx);
    case "POST /v1/usage/record":
      return usageRecord(request, ctx);
    default:
      return fail(ctx, "NOT_FOUND", "Endpoint not found.", 404);
  }
}

async function list(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, []);
  const userId = ctx.userId;
  if (!body || !userId) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  const result = await ctx.env.DB.prepare(
    `SELECT id, title, pinned, agent, mode, model, mcp_servers, board_id, project, kiro_session_id, created_at, updated_at
     FROM chats WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC LIMIT 200`,
  )
    .bind(userId)
    .all();
  return ok(ctx, { chats: result.results ?? [] });
}

async function create(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["title", "agent", "mode", "model", "mcp_servers", "board_id", "project"]);
  const userId = ctx.userId;
  if (!body || !userId) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  const agent = optionalName(body.agent);
  const model = optionalName(body.model);
  const mode = body.mode === undefined || body.mode === null ? null : body.mode;
  if (agent === undefined && body.agent !== undefined) return fail(ctx, "VALIDATION_ERROR", "Invalid agent.", 422, "agent");
  if (model === undefined && body.model !== undefined) return fail(ctx, "VALIDATION_ERROR", "Invalid model.", 422, "model");
  if (mode !== null && mode !== "default" && mode !== "spec") return fail(ctx, "VALIDATION_ERROR", "Invalid mode.", 422, "mode");

  const servers = parseServers(body.mcp_servers);
  if (servers === null) return fail(ctx, "VALIDATION_ERROR", "Invalid MCP server list.", 422, "mcp_servers");
  const boardId = body.board_id === undefined || body.board_id === null ? null : id(body.board_id);
  if (body.board_id !== undefined && body.board_id !== null && boardId === null) {
    return fail(ctx, "VALIDATION_ERROR", "Invalid board.", 422, "board_id");
  }
  if (boardId !== null && !(await canUseBoard(ctx.env, ctx.actor, boardId))) {
    return fail(ctx, "NOT_FOUND", "Board not found.", 404, "board_id");
  }

  const project = projectId(body.project);
  if (project === false) return fail(ctx, "VALIDATION_ERROR", "Invalid project.", 422, "project");

  const chatId = crypto.randomUUID().replace(/-/g, "");
  const title = cleanTitle(body.title) ?? "New chat";
  await ctx.env.DB.prepare(
    "INSERT INTO chats (id, user_id, title, agent, mode, model, mcp_servers, board_id, project) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(chatId, userId, title, agent ?? null, mode, model ?? null, servers ?? null, boardId, project)
    .run();
  return ok(ctx, { chat: { id: chatId, title, pinned: 0, agent: agent ?? null, mode, model: model ?? null } }, 201);
}

async function get(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["chat_id"]);
  const userId = ctx.userId;
  const chatId = body ? id(body.chat_id) : null;
  if (!userId || !chatId) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);

  const chat = await ctx.env.DB.prepare(
    `SELECT id, title, pinned, agent, mode, model, mcp_servers, board_id, project, kiro_session_id, created_at, updated_at
     FROM chats WHERE id = ? AND user_id = ?`,
  )
    .bind(chatId, userId)
    .first();
  if (!chat) return fail(ctx, "NOT_FOUND", "Chat not found.", 404);

  const turns = await ctx.env.DB.prepare(
    `SELECT id, role, content, events, credits, created_at FROM chat_turns
     WHERE chat_id = ? AND user_id = ? ORDER BY created_at ASC, rowid ASC LIMIT ${MAX_TURNS_PER_CHAT}`,
  )
    .bind(chatId, userId)
    .all();
  return ok(ctx, { chat, turns: turns.results ?? [] });
}

async function update(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["chat_id", "title", "pinned", "kiro_session_id"]);
  const userId = ctx.userId;
  const chatId = body ? id(body.chat_id) : null;
  if (!body || !userId || !chatId) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);

  const sets: string[] = [];
  const values: unknown[] = [];
  if (body.title !== undefined) {
    const title = cleanTitle(body.title);
    if (!title) return fail(ctx, "VALIDATION_ERROR", "Title must not be empty.", 422, "title");
    sets.push("title = ?");
    values.push(title);
  }
  if (body.pinned !== undefined) {
    if (typeof body.pinned !== "boolean") return fail(ctx, "VALIDATION_ERROR", "pinned must be a boolean.", 422, "pinned");
    sets.push("pinned = ?");
    values.push(body.pinned ? 1 : 0);
  }
  if (body.kiro_session_id !== undefined) {
    const sid = body.kiro_session_id;
    if (sid !== null && (typeof sid !== "string" || !SESSION_RE.test(sid))) {
      return fail(ctx, "VALIDATION_ERROR", "Invalid session id.", 422, "kiro_session_id");
    }
    sets.push("kiro_session_id = ?");
    values.push(sid);
  }
  if (sets.length === 0) return fail(ctx, "VALIDATION_ERROR", "Nothing to update.", 422);

  const result = await ctx.env.DB.prepare(
    `UPDATE chats SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ? AND user_id = ?`,
  )
    .bind(...values, chatId, userId)
    .run();
  if (!result.meta.changes) return fail(ctx, "NOT_FOUND", "Chat not found.", 404);
  return ok(ctx, { updated: true });
}

async function remove(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["chat_id"]);
  const userId = ctx.userId;
  const chatId = body ? id(body.chat_id) : null;
  if (!userId || !chatId) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  const result = await ctx.env.DB.batch([
    ctx.env.DB.prepare("DELETE FROM chat_turns WHERE chat_id = ? AND user_id = ?").bind(chatId, userId),
    ctx.env.DB.prepare("DELETE FROM chats WHERE id = ? AND user_id = ?").bind(chatId, userId),
  ]);
  if (!result[1].meta.changes) return fail(ctx, "NOT_FOUND", "Chat not found.", 404);
  return ok(ctx, { deleted: true });
}

async function appendTurns(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["chat_id", "turns", "kiro_session_id", "agent", "mode", "model", "mcp_servers"]);
  const userId = ctx.userId;
  const chatId = body ? id(body.chat_id) : null;
  if (!body || !userId || !chatId || !Array.isArray(body.turns) || body.turns.length < 1 || body.turns.length > 4) {
    return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  }
  if (!(await ownsChat(ctx.env, userId, chatId))) return fail(ctx, "NOT_FOUND", "Chat not found.", 404);

  const count = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM chat_turns WHERE chat_id = ?")
    .bind(chatId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) + body.turns.length > MAX_TURNS_PER_CHAT) {
    return fail(ctx, "CHAT_FULL", "This chat reached its size limit. Start a new chat.", 409);
  }

  const statements: D1PreparedStatement[] = [];
  let firstUserText: string | null = null;
  for (const raw of body.turns) {
    if (typeof raw !== "object" || raw === null) return fail(ctx, "VALIDATION_ERROR", "Invalid turn.", 422);
    const turn = raw as Record<string, unknown>;
    if (!Object.keys(turn).every((k) => ["role", "content", "events", "credits"].includes(k))) {
      return fail(ctx, "VALIDATION_ERROR", "Invalid turn.", 422);
    }
    if (turn.role !== "user" && turn.role !== "assistant") return fail(ctx, "VALIDATION_ERROR", "Invalid role.", 422, "role");
    if (typeof turn.content !== "string" || turn.content.length > MAX_CONTENT) {
      return fail(ctx, "VALIDATION_ERROR", "Invalid content.", 422, "content");
    }
    let events: string | null = null;
    if (turn.events !== undefined && turn.events !== null) {
      events = JSON.stringify(turn.events);
      if (events.length > MAX_EVENTS_JSON) events = null; // too large to keep: drop the timeline, keep the text
    }
    const credits = typeof turn.credits === "number" && turn.credits >= 0 && turn.credits <= MAX_CREDITS_PER_EVENT ? turn.credits : 0;
    if (turn.role === "user" && firstUserText === null) firstUserText = turn.content;
    statements.push(
      ctx.env.DB.prepare(
        "INSERT INTO chat_turns (id, chat_id, user_id, role, content, events, credits) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).bind(crypto.randomUUID().replace(/-/g, ""), chatId, userId, turn.role, turn.content, events, credits),
    );
  }

  const sets = ["updated_at = datetime('now')"];
  const values: unknown[] = [];
  if (body.kiro_session_id !== undefined) {
    const sid = body.kiro_session_id;
    if (sid !== null && (typeof sid !== "string" || !SESSION_RE.test(sid))) {
      return fail(ctx, "VALIDATION_ERROR", "Invalid session id.", 422, "kiro_session_id");
    }
    sets.push("kiro_session_id = ?");
    values.push(sid);
  }
  for (const key of ["agent", "model"] as const) {
    const parsed = optionalName(body[key]);
    if (body[key] !== undefined) {
      if (parsed === undefined) return fail(ctx, "VALIDATION_ERROR", `Invalid ${key}.`, 422, key);
      sets.push(`${key} = ?`);
      values.push(parsed);
    }
  }
  if (body.mode !== undefined) {
    if (body.mode !== null && body.mode !== "default" && body.mode !== "spec") {
      return fail(ctx, "VALIDATION_ERROR", "Invalid mode.", 422, "mode");
    }
    sets.push("mode = ?");
    values.push(body.mode);
  }
  if (body.mcp_servers !== undefined) {
    const servers = parseServers(body.mcp_servers);
    if (servers === null) return fail(ctx, "VALIDATION_ERROR", "Invalid MCP server list.", 422, "mcp_servers");
    sets.push("mcp_servers = ?");
    values.push(servers);
  }
  statements.push(
    ctx.env.DB.prepare(`UPDATE chats SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`).bind(
      ...values,
      chatId,
      userId,
    ),
  );
  // An untitled chat takes its name from the first user message.
  if (firstUserText) {
    statements.push(
      ctx.env.DB.prepare("UPDATE chats SET title = ? WHERE id = ? AND user_id = ? AND title = 'New chat'").bind(
        cleanTitle(firstUserText) ?? "New chat",
        chatId,
        userId,
      ),
    );
  }
  await ctx.env.DB.batch(statements);
  return ok(ctx, { saved: true }, 201);
}

async function monthUsage(env: Env, userId: string): Promise<{ used: number; limit: number | null }> {
  const [used, user] = await Promise.all([
    env.DB.prepare(
      `SELECT COALESCE(SUM(credits), 0) AS used FROM usage_events
       WHERE user_id = ? AND created_at >= strftime('%Y-%m-01 00:00:00', 'now')`,
    )
      .bind(userId)
      .first<{ used: number }>(),
    env.DB.prepare("SELECT monthly_credit_limit AS lim FROM users WHERE id = ?")
      .bind(userId)
      .first<{ lim: number | null }>(),
  ]);
  return { used: Math.round((used?.used ?? 0) * 10000) / 10000, limit: user?.lim ?? null };
}

async function usageCheck(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, []);
  const userId = ctx.userId;
  if (!body || !userId) return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  const { used, limit } = await monthUsage(ctx.env, userId);
  return ok(ctx, {
    used,
    limit,
    remaining: limit === null ? null : Math.max(0, Math.round((limit - used) * 10000) / 10000),
    exceeded: limit !== null && used >= limit,
  });
}

async function usageRecord(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readBody(request, ["credits"]);
  const userId = ctx.userId;
  const credits = body?.credits;
  if (!userId || typeof credits !== "number" || !Number.isFinite(credits) || credits < 0 || credits > MAX_CREDITS_PER_EVENT) {
    return fail(ctx, "VALIDATION_ERROR", "Invalid request body.", 422);
  }
  if (credits > 0) {
    await ctx.env.DB.prepare("INSERT INTO usage_events (id, user_id, credits) VALUES (?, ?, ?)")
      .bind(crypto.randomUUID().replace(/-/g, ""), userId, credits)
      .run();
  }
  return ok(ctx, { recorded: credits > 0 }, 201);
}
