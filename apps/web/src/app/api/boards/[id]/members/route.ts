import { NextRequest } from "next/server";

import { authCall } from "@/lib/auth";
import { jsonBffError } from "@/lib/bff";
import { ID_PATTERN, ok, readJsonBody, withUser } from "@/lib/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Params {
  params: Promise<{ id: string }>;
}

/** Members an owner assigned to this board. */
export function GET(request: NextRequest, { params }: Params) {
  return withUser(request, async (user) => {
    if (user.role !== "owner") return jsonBffError("FORBIDDEN", "Only an owner can manage board access.", 403);
    const { id } = await params;
    if (!ID_PATTERN.test(id)) return jsonBffError("NOT_FOUND", "Not found.", 404);
    const res = await authCall<{ user_ids: string[] }>("/v1/boards/members", { device_id: id }, "POST", user.sessionToken);
    if (res.status === 404) return jsonBffError("NOT_FOUND", "Board not found.", 404);
    if (res.status !== 200 || !res.data) return jsonBffError("UPSTREAM_ERROR", "Could not load board access.", 502);
    return ok(res.data);
  });
}

/** Give or take away a member's access to this board. */
export function POST(request: NextRequest, { params }: Params) {
  return withUser(request, async (user) => {
    if (user.role !== "owner") return jsonBffError("FORBIDDEN", "Only an owner can manage board access.", 403);
    const { id } = await params;
    if (!ID_PATTERN.test(id)) return jsonBffError("NOT_FOUND", "Not found.", 404);
    const body = await readJsonBody(request, ["user_id", "assigned"], 1024);
    if (!body || typeof body.user_id !== "string" || !ID_PATTERN.test(body.user_id) || typeof body.assigned !== "boolean") {
      return jsonBffError("VALIDATION_ERROR", "Invalid request body.", 422);
    }
    const res = await authCall(
      "/v1/boards/assign",
      { device_id: id, user_id: body.user_id, assigned: body.assigned },
      "POST",
      user.sessionToken,
    );
    if (res.status === 404) return jsonBffError("NOT_FOUND", "Board or user not found.", 404);
    if (res.status === 422) return jsonBffError("VALIDATION_ERROR", "Owners already use every board.", 422);
    if (res.status !== 200) return jsonBffError("UPSTREAM_ERROR", "Could not change board access.", 502);
    return ok(res.data);
  });
}
