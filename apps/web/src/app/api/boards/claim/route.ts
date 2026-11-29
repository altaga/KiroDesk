import { NextRequest } from "next/server";

import { authCall } from "@/lib/auth";
import { jsonBffError } from "@/lib/bff";
import { ok, readJsonBody, withUser } from "@/lib/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Owner confirms the Pair ID an unpaired board showed during USB setup; the board becomes theirs. */
export function POST(request: NextRequest) {
  return withUser(request, async (user) => {
    if (user.role !== "owner") return jsonBffError("FORBIDDEN", "Only an owner can add boards.", 403);
    const body = await readJsonBody(request, ["code", "name"], 512);
    const code = typeof body?.code === "string" ? body.code.trim().toUpperCase() : "";
    if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) {
      return jsonBffError("VALIDATION_ERROR", "Enter the code the board shows.", 422);
    }
    const name = typeof body?.name === "string" ? body.name.replace(/\s+/g, " ").trim().slice(0, 64) : "";
    const res = await authCall<{ board: { id: string; name: string } }>(
      "/v1/boards/claim",
      name ? { code, name } : { code },
      "POST",
      user.sessionToken,
    );
    if (res.status === 404) return jsonBffError("PAIRING_INVALID", "That code is invalid or expired. Check the code and retry.", 404);
    if (res.status === 409) return jsonBffError(res.code ?? "BOARD_LIMIT", "Board limit reached.", 409);
    if (res.status !== 201 || !res.data) return jsonBffError("CLAIM_FAILED", "Could not add the board.", 502);
    return ok(res.data, 201);
  });
}
