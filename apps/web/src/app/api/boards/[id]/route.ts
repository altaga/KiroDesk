import { NextRequest } from "next/server";

import { authCall } from "@/lib/auth";
import { jsonBffError, resetBoard } from "@/lib/bff";
import { ID_PATTERN, ok, withUser } from "@/lib/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Remove a board completely.
 *
 * 1. Reset the board through the relay: it signs out of every Kiro account, deletes per-account
 *    Kiro data, forgets its KiroDesk pairing and returns to setup mode, ready to be added again.
 * 2. Only then delete the board, its members and its pairing codes in KiroDesk.
 *
 * An offline board cannot be reset now. The caller gets BOARD_OFFLINE and must ask again with
 * `?force=true`; the board then resets itself the next time it connects, because KiroDesk no
 * longer accepts its token.
 */
export function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withUser(request, async (user) => {
    if (user.role !== "owner") return jsonBffError("FORBIDDEN", "Only an owner can remove boards.", 403);
    const { id } = await params;
    if (!ID_PATTERN.test(id)) return jsonBffError("NOT_FOUND", "Not found.", 404);
    const force = request.nextUrl.searchParams.get("force") === "true";

    const reset = await resetBoard(id, user.sessionToken);
    if (reset.state === "not_found") return jsonBffError("NOT_FOUND", "Board not found.", 404);
    if (reset.state === "offline" && !force) {
      return jsonBffError(
        "BOARD_OFFLINE",
        "The board is offline or not answering, so it cannot be reset now. Remove it anyway and it resets itself the next time it connects.",
        409,
      );
    }
    if (reset.state === "failed") {
      return jsonBffError("BOARD_RESET_FAILED", reset.message, 502);
    }

    const res = await authCall("/v1/boards/remove", { device_id: id }, "POST", user.sessionToken);
    if (res.status === 404) return jsonBffError("NOT_FOUND", "Board not found.", 404);
    if (res.status !== 200) return jsonBffError("BOARD_REMOVE_FAILED", "Could not remove the board.", 502);
    return ok({ removed: true, reset: reset.state === "reset", api_key_configured: reset.state === "reset" && reset.apiKeyConfigured });
  });
}
