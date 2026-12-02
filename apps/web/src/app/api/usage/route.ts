import { NextRequest } from "next/server";

import { callForUser, ok, withUser } from "@/lib/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Credits used this month, for display only. KiroDesk sets no credit limit: runs spend the credits of
// the Kiro account signed in on the board, whose own plan limit applies.
export function GET(request: NextRequest) {
  return withUser(request, async (user) => {
    const { response, data } = await callForUser<{ used?: number }>("/v1/usage/check", user);
    if (response) return response;
    return ok({ used: data?.used ?? 0, limit: null, remaining: null, exceeded: false });
  });
}
