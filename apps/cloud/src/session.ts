import { sha256Hex } from "./crypto";
import type { Env } from "./env";

/**
 * Caller identity for user-scoped routes. The BFF forwards the raw session cookie value in
 * `X-KD-Session`; the Cloud Relay hashes it and looks it up itself, so a request body can never
 * choose which account it acts for.
 */

export const SESSION_ABSOLUTE_SECONDS = 7 * 24 * 3600;
export const SESSION_IDLE_SECONDS = 24 * 3600;
const HEX64_RE = /^[a-f0-9]{64}$/;

export interface Actor {
  id: string;
  email: string;
  role: "owner" | "member";
  sessionHash: string;
}

export async function resolveActor(request: Request, env: Env): Promise<Actor | null> {
  const raw = request.headers.get("x-kd-session")?.trim() ?? "";
  if (raw.length < 32 || raw.length > 128) return null;
  const sessionHash = await sha256Hex(raw);
  return actorFromHash(env, sessionHash);
}

export async function actorFromHash(env: Env, sessionHash: string): Promise<Actor | null> {
  if (!HEX64_RE.test(sessionHash)) return null;
  const row = await env.DB.prepare(
    `SELECT u.id AS id, u.email AS email, u.role AS role
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND u.status = 'active'
       AND s.expires_at > datetime('now')
       AND s.last_seen_at > datetime('now', ?)`,
  )
    .bind(sessionHash, `-${SESSION_IDLE_SECONDS} seconds`)
    .first<{ id: string; email: string; role: "owner" | "member" }>();
  if (!row) return null;
  await env.DB.prepare(
    "UPDATE sessions SET last_seen_at = datetime('now') WHERE id = ? AND last_seen_at < datetime('now', '-60 seconds')",
  )
    .bind(sessionHash)
    .run();
  return { id: row.id, email: row.email, role: row.role, sessionHash };
}

/** Owners use every board; members only boards an owner assigned to them. */
export async function canUseBoard(env: Env, actor: Actor, deviceId: string): Promise<boolean> {
  const row =
    actor.role === "owner"
      ? await env.DB.prepare("SELECT 1 AS x FROM devices WHERE id = ?").bind(deviceId).first<{ x: number }>()
      : await env.DB.prepare(
          "SELECT 1 AS x FROM board_members m JOIN devices d ON d.id = m.device_id WHERE m.device_id = ? AND m.user_id = ?",
        )
          .bind(deviceId, actor.id)
          .first<{ x: number }>();
  return row !== null;
}
