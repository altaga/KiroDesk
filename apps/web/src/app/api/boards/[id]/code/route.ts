import { NextRequest } from "next/server";

import { authCall } from "@/lib/auth";
import { jsonBffError } from "@/lib/bff";
import { ID_PATTERN, ok, withUser } from "@/lib/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withUser(request, async (user) => {
    if (user.role !== "owner") return jsonBffError("FORBIDDEN", "Only an owner can pair boards.", 403);
    const { id } = await params;
    if (!ID_PATTERN.test(id)) return jsonBffError("NOT_FOUND", "Not found.", 404);
    const res = await authCall<{ pairing: { code: string; expires_in_minutes: number } }>(
      "/v1/boards/code",
      { device_id: id },
      "POST",
      user.sessionToken,
    );
    if (res.status === 404) return jsonBffError("NOT_FOUND", "Board not found.", 404);
    if (res.status !== 201 || !res.data) return jsonBffError("PAIRING_FAILED", "Could not create a pairing code.", 502);
    return ok(res.data, 201);
  });
}
