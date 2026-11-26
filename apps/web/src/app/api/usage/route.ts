import { NextRequest } from "next/server";

import { callForUser, ok, withUser } from "@/lib/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  return withUser(request, async (user) => {
    const { response, data } = await callForUser("/v1/usage/check", user);
    return response ?? ok(data);
  });
}
