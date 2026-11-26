/** Shared (edge-safe) constants for the session cookie and account roles. */
export const SESSION_COOKIE = "__Host-kd_sid";
export const SESSION_MAX_AGE_SECONDS = 7 * 24 * 3600;

export type AccountRole = "owner" | "member";

export interface SessionUser {
  id: string;
  email: string;
  role: AccountRole;
}
