"use client";

import type { ApiEnvelope } from "@kiro-desk/shared";

const HEADERS = { "Content-Type": "application/json", "X-Requested-With": "KiroDesk-Cockpit" };

async function del(id: string, force: boolean): Promise<ApiEnvelope<{ removed: boolean; reset: boolean; api_key_configured: boolean }> | null> {
  try {
    const res = await fetch(`/api/boards/${encodeURIComponent(id)}${force ? "?force=true" : ""}`, { method: "DELETE", headers: HEADERS });
    return (await res.json().catch(() => null)) as ApiEnvelope<{ removed: boolean; reset: boolean; api_key_configured: boolean }> | null;
  } catch {
    return null;
  }
}

/**
 * Remove a board completely, after the owner confirms: the board signs out of every Kiro account,
 * deletes its Kiro data, forgets its pairing and goes back to setup mode; then KiroDesk deletes it.
 * Returns true when the board was removed.
 */
export async function removeBoardCompletely(board: { id: string; name: string }): Promise<boolean> {
  const ok = window.confirm(
    `Remove “${board.name}” completely?\n\n` +
      "• The board signs out of every Kiro account and deletes its Kiro data.\n" +
      "• It forgets this KiroDesk account and goes back to setup mode, ready to be added again.\n" +
      "• Its members lose access.\n\nThis cannot be undone.",
  );
  if (!ok) return false;

  let res = await del(board.id, false);
  if (!res?.ok && res?.error?.code === "BOARD_OFFLINE") {
    const force = window.confirm(
      `“${board.name}” is offline or not answering, so it cannot be reset right now.\n\n` +
        "Remove it anyway? The next time it connects, KiroDesk tells it that you removed it, and the board resets itself: it signs out of Kiro, deletes its Kiro data and goes back to setup mode.",
    );
    if (!force) return false;
    res = await del(board.id, true);
  }
  if (!res?.ok) {
    window.alert(res?.error?.message ?? "Could not remove the board.");
    return false;
  }
  if (res.data?.api_key_configured) {
    window.alert(
      `“${board.name}” was removed and signed out of Kiro, but its API settings still hold a KIRO_API_KEY. Remove it from apps/api/.env on the board if that key should go too.`,
    );
  }
  return true;
}
