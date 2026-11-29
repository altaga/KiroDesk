import { NextRequest } from "next/server";

import { authCall } from "@/lib/auth";
import { jsonBffError } from "@/lib/bff";
import { ok, withUser } from "@/lib/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The browser's public IP as Vercel reports it (clients cannot set x-vercel-forwarded-for). */
function clientIp(request: NextRequest): string | null {
  const raw = request.headers.get("x-vercel-forwarded-for") ?? request.headers.get("x-real-ip") ?? "";
  const first = raw.split(",")[0]?.trim() ?? "";
  return /^[0-9a-fA-F:.]{2,45}$/.test(first) ? first : null;
}

/** Unpaired boards that announced themselves from this browser's network. Owners only. */
export function GET(request: NextRequest) {
  return withUser(request, async (user) => {
    if (user.role !== "owner") return jsonBffError("FORBIDDEN", "Only an owner can add boards.", 403);
    const ip = clientIp(request);
    if (!ip) return ok({ boards: [] });
    const res = await authCall<{ boards: unknown[] }>("/v1/boards/nearby", { client_ip: ip }, "POST", user.sessionToken);
    if (res.status !== 200 || !res.data) return jsonBffError("UPSTREAM_ERROR", "Could not look for boards.", 502);
    return ok(res.data);
  });
}
