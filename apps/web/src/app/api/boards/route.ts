import { NextRequest } from "next/server";

import { authCall } from "@/lib/auth";
import { jsonBffError } from "@/lib/bff";
import { ok, readJsonBody, withUser } from "@/lib/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function cloudOrigin(): string | null {
  try {
    return new URL(process.env.KIRODESK_AUTH_URL ?? "").origin;
  } catch {
    return null;
  }
}

export function GET(request: NextRequest) {
  return withUser(request, async (user) => {
    const res = await authCall<{ boards: unknown[] }>("/v1/boards/list", {}, "POST", user.sessionToken);
    if (res.status !== 200 || !res.data) return jsonBffError("UPSTREAM_ERROR", "Could not load boards.", 502);
    return ok({ boards: res.data.boards, cloud_url: cloudOrigin() });
  });
}

export function POST(request: NextRequest) {
  return withUser(request, async (user) => {
    if (user.role !== "owner") return jsonBffError("FORBIDDEN", "Only an owner can add boards.", 403);
    const body = await readJsonBody(request, ["name"], 2048);
    if (!body || typeof body.name !== "string") {
      return jsonBffError("VALIDATION_ERROR", "A board name is required.", 422);
    }
    const res = await authCall<{ board: { id: string; name: string }; pairing: { code: string; expires_in_minutes: number } }>(
      "/v1/boards/create",
      { name: body.name },
      "POST",
      user.sessionToken,
    );
    if (res.status !== 201 || !res.data) {
      return jsonBffError(res.code ?? "BOARD_CREATE_FAILED", "Could not add the board.", res.status === 409 ? 409 : 422);
    }
    return ok({ ...res.data, cloud_url: cloudOrigin() }, 201);
  });
}
